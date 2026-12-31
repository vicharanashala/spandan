import { useCallback, useEffect, useRef, useState } from 'react'
import { TAB_ID } from '../lib/tabId.js'

// Co-hosts: the live coordination between the hosts (owner + co-hosts) of one room. Server side:
// backend/src/services/hostSync.js. One host captures audio at a time (the "driver"); the others see the
// driver's transcript and the same review popups. The console passes callbacks for what the other hosts
// do; they are read through a ref, so the page can pass fresh closures on every render.
//
// callbacks: onTaken(by)                 another host took over capture from this console
//            onDrafts({ kind, batchId, questions, by })   a host's review popup opened
//            onLaunched({ batchId, position, by, byId })  a host launched a question of a shared batch
//            onDecision({ batchId, position, by })        a host rejected one
//            onSettings(settings, by)    a host saved the room settings
//            onRemoved()                 the owner removed this co-host
//            onHandoff({ text, segment, timeLeft, by })  the driver this console replaced handed over its segment
const HEARTBEAT_MS = 15000
const MIRROR_MS = 1500

export default function useHostSync({ socket, isConnected, roomCode, userId, live, callbacks }) {
  const cb = useRef(callbacks)
  cb.current = callbacks
  const [holder, setHolder] = useState(null)           // { userId, name, since } | null
  const [mirror, setMirror] = useState(null)           // { text, segment, timeLeft, paused } from the driver
  const holdingRef = useRef(false)
  const me = String(userId || '')
  const isDriver = !!holder && holder.userId === me && holdingRef.current
  const othersDriving = !!holder && holder.userId !== me

  // A different room (or user): forget the previous room's driver and transcript
  useEffect(() => { setHolder(null); setMirror(null); holdingRef.current = false }, [roomCode, me])

  useEffect(() => {
    if (!socket || !roomCode) return
    const mine = (d) => d?.roomCode === roomCode
    const onState = (d) => {
      if (!mine(d)) return
      setHolder(d.holder || null)
      if (!d.holder || d.holder.userId === me) setMirror(null)
    }
    const onTaken = (d) => { if (!mine(d)) return; holdingRef.current = false; cb.current?.onTaken?.(d.by) }
    const onMirror = (d) => { if (mine(d)) setMirror({ text: d.text, segment: d.segment, timeLeft: d.timeLeft, paused: d.paused }) }
    const onDrafts = (d) => { if (mine(d)) cb.current?.onDrafts?.(d) }
    const onLaunched = (d) => { if (mine(d)) cb.current?.onLaunched?.(d) }
    const onDecision = (d) => { if (mine(d)) cb.current?.onDecision?.(d) }
    // Every host console takes a settings save except the tab that made it (byTab); without byTab (older
    // server) fall back to skipping the saver's whole account.
    const onSettings = (d) => {
      if (!mine(d) || !d?.settings) return // this room only
      if (d.byTab ? d.byTab === TAB_ID : String(d.by) === me) return
      cb.current?.onSettings?.(d.settings, d.by)
    }
    const onRemoved = (d) => { if (mine(d)) cb.current?.onRemoved?.() }
    const onHandoff = (d) => { if (mine(d) && holdingRef.current) cb.current?.onHandoff?.(d) }
    socket.on('capture:state', onState)
    socket.on('capture:taken', onTaken)
    socket.on('transcript:mirror', onMirror)
    socket.on('drafts:ready', onDrafts)
    socket.on('batch:launched', onLaunched)
    socket.on('batch:decision', onDecision)
    socket.on('room:settings', onSettings)
    socket.on('cohost:removed', onRemoved)
    socket.on('capture:handoff', onHandoff)
    return () => {
      socket.off('capture:state', onState)
      socket.off('capture:taken', onTaken)
      socket.off('transcript:mirror', onMirror)
      socket.off('drafts:ready', onDrafts)
      socket.off('batch:launched', onLaunched)
      socket.off('batch:decision', onDecision)
      socket.off('room:settings', onSettings)
      socket.off('cohost:removed', onRemoved)
      socket.off('capture:handoff', onHandoff)
    }
  }, [socket, roomCode, me])

  // Ask to become the driver. { ok: true } | { ok: false, holder } | { ok: false, error }. Without a live
  // socket the console still works on its own (single teacher), so capture is not blocked.
  const claim = useCallback((takeover = false) => new Promise((resolve) => {
    if (!socket || !isConnected || !roomCode) return resolve({ ok: true, offline: true })
    socket.timeout(5000).emit('capture:claim', { roomCode, takeover }, (err, res) => {
      if (err) return resolve({ ok: true, offline: true }) // no answer: don't stop the teacher
      if (res?.ok) { holdingRef.current = true; setHolder(res.holder) }
      resolve(res || { ok: false })
    })
  }), [socket, isConnected, roomCode])

  const release = useCallback(() => {
    if (!holdingRef.current) return
    holdingRef.current = false
    if (socket && roomCode) socket.emit('capture:release', { roomCode })
  }, [socket, roomCode])

  // Keep the lock alive while driving; losing it (TTL ran out, another tab) counts as being taken over.
  useEffect(() => {
    if (!socket || !roomCode || !isDriver) return
    const id = setInterval(() => {
      socket.timeout(5000).emit('capture:heartbeat', { roomCode }, (err, res) => {
        if (!err && res && res.ok === false && holdingRef.current) {
          holdingRef.current = false
          cb.current?.onTaken?.(null)
        }
      })
    }, HEARTBEAT_MS)
    return () => clearInterval(id)
  }, [socket, roomCode, isDriver])

  // The driver's transcript, at most every MIRROR_MS (the last state always goes out).
  const lastSent = useRef(0)
  const pending = useRef(null)
  const timer = useRef(null)
  const sendMirror = useCallback((payload) => {
    if (!socket || !roomCode || !holdingRef.current) return
    pending.current = payload
    const flush = () => {
      timer.current = null
      if (!pending.current || !holdingRef.current) return
      socket.emit('transcript:mirror', { roomCode, ...pending.current })
      pending.current = null
      lastSent.current = Date.now()
    }
    const wait = MIRROR_MS - (Date.now() - lastSent.current)
    if (wait <= 0) flush()
    else if (!timer.current) timer.current = setTimeout(flush, wait)
  }, [socket, roomCode])
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  // After being taken over: hand this console's segment (text so far, segment, time left) to the new driver.
  // Resolves true when the server delivered it.
  const handoff = useCallback((payload) => new Promise((resolve) => {
    if (!socket || !roomCode) return resolve(false)
    socket.timeout(5000).emit('capture:handoff', { roomCode, ...payload }, (err, res) => resolve(!err && res?.ok === true))
  }), [socket, roomCode])

  const shareDrafts = useCallback((kind, batchId, questions) => {
    if (socket && roomCode && live && questions?.length) socket.emit('drafts:ready', { roomCode, kind, batchId, questions })
  }, [socket, roomCode, live])
  const shareRejection = useCallback((batchId, position) => {
    if (socket && roomCode && live && batchId != null && Number.isInteger(position)) socket.emit('batch:decision', { roomCode, batchId, position, decision: 'rejected' })
  }, [socket, roomCode, live])

  // Leaving the console frees the lock at once (disconnect also does, server side).
  useEffect(() => () => {
    if (holdingRef.current && socket && roomCode) socket.emit('capture:release', { roomCode })
    holdingRef.current = false
  }, [socket, roomCode])

  return { holder, isDriver, othersDriving, mirror, claim, release, sendMirror, handoff, shareDrafts, shareRejection }
}
