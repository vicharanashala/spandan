import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

// Co-host UI: the notification bell, the owner's Invite co-hosts dialog and the join page.

jest.mock('../config.js', () => ({ API_URL: '/spandan/api', BASE_PATH: '/spandan', SOCKET_URL: '' }))
const mockAuth = { token: 'tok', isAuthenticated: true, user: { _id: 't1', name: 'Asha', role: 'teacher' } }
jest.mock('../stores/authStore', () => {
  const hook = (sel) => (sel ? sel(mockAuth) : mockAuth)
  hook.getState = () => mockAuth
  return { __esModule: true, default: hook }
})
const handlers = {}
const mockSocket = { on: (ev, fn) => { handlers[ev] = fn }, off: (ev) => { delete handlers[ev] } }
jest.mock('../stores/socketStore', () => {
  const hook = (sel) => (sel ? sel({ socket: mockSocket }) : { socket: mockSocket })
  hook.getState = () => ({ socket: mockSocket })
  return { __esModule: true, default: hook }
})
const mockConfirm = jest.fn(async () => true)
jest.mock('../lib/appDialog', () => ({ showConfirm: (...a) => mockConfirm(...a), showAlert: jest.fn() }))
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false, useMediaQuery: () => false }))
const mockNavigate = jest.fn()
jest.mock('react-router-dom', () => ({ ...jest.requireActual('react-router-dom'), useNavigate: () => mockNavigate }))

import { MemoryRouter, Routes, Route } from 'react-router-dom'
import NotificationBell from '../components/NotificationBell'
import CohostDialog from '../components/CohostDialog'
import CohostJoinPage from '../pages/CohostJoinPage'

// fetch router: url+method -> response body (status 200 unless { __status })
let routes
const reply = (body) => ({ ok: !(body && body.__status >= 400), status: body?.__status || 200, json: async () => body })
beforeEach(() => {
  mockNavigate.mockReset(); mockConfirm.mockClear()
  routes = {}
  global.fetch = jest.fn(async (url, opts = {}) => {
    const bodyKey = opts.body ? JSON.parse(opts.body).key : undefined
    const key = `${opts.method || 'GET'} ${url}`
    const r = (bodyKey !== undefined ? routes[`${key} ${bodyKey}`] : undefined) ?? routes[key]
    return reply(typeof r === 'function' ? r(opts) : r ?? {})
  })
})

describe('NotificationBell', () => {
  const two = { notifications: [
    { id: 'n1', type: 'cohost:invite', title: 'Ravi invited you to co-host DBMS', body: 'Open the invite', link: '/teacher/cohost/tok123', read: false, createdAt: new Date().toISOString() },
    { id: 'n2', type: 'cohost:joined', title: 'Old one', link: null, read: true, createdAt: new Date(Date.now() - 7200e3).toISOString() }
  ], unread: 1 }

  it('shows the unread count, lists notifications and opens a link (marking it read)', async () => {
    routes['GET /spandan/api/notifications'] = two
    render(<MemoryRouter><NotificationBell /></MemoryRouter>)
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 unread' })
    fireEvent.click(bell)
    expect(await screen.findByText('Ravi invited you to co-host DBMS')).toBeTruthy()
    expect(screen.getByText('2 h ago')).toBeTruthy()
    fireEvent.click(screen.getByText('Ravi invited you to co-host DBMS'))
    expect(mockNavigate).toHaveBeenCalledWith('/teacher/cohost/tok123')
    expect(global.fetch).toHaveBeenCalledWith('/spandan/api/notifications/n1/read', expect.objectContaining({ method: 'PATCH' }))
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy()
  })

  it('a live notification raises the count; Mark all read clears it', async () => {
    routes['GET /spandan/api/notifications'] = { notifications: [], unread: 0 }
    render(<MemoryRouter><NotificationBell /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Notifications' })
    act(() => handlers['notification:new']({ id: 'n9', title: 'Tara joined DBMS as co-host', read: false, createdAt: new Date().toISOString() }))
    fireEvent.click(screen.getByRole('button', { name: 'Notifications, 1 unread' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }))
    expect(global.fetch).toHaveBeenCalledWith('/spandan/api/notifications/read-all', expect.objectContaining({ method: 'POST' }))
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy()
  })
})

describe('NotificationBell across accounts', () => {
  it("another account signing in (same tab) never sees the previous user's notifications", async () => {
    routes['GET /spandan/api/notifications'] = { notifications: [{ id: 'a1', title: 'Private to Asha', read: false, createdAt: new Date().toISOString() }], unread: 1 }
    const { rerender } = render(<MemoryRouter><NotificationBell /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }))
    expect(await screen.findByText('Private to Asha')).toBeTruthy()
    routes['GET /spandan/api/notifications'] = { notifications: [{ id: 'b1', title: 'For Bala', read: true, createdAt: new Date().toISOString() }], unread: 0 }
    const prev = mockAuth.user
    mockAuth.user = { _id: 't2', name: 'Bala', role: 'teacher' }
    rerender(<MemoryRouter><NotificationBell /></MemoryRouter>)
    await waitFor(() => expect(screen.queryByText('Private to Asha')).toBeNull())
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy() // list closed, count reset
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('For Bala')).toBeTruthy()
    mockAuth.user = prev
  })
})

describe('CohostDialog (owner)', () => {
  const base = '/spandan/api/rooms/r1/cohost-invite'
  it('creates a link + code, copies, sends an email invite and removes a co-host after confirming', async () => {
    routes[`GET ${base}`] = { invite: null, coHosts: [{ id: 'u2', name: 'Tara', email: 'tara@x.edu' }], requests: [] }
    routes[`POST ${base}`] = { invite: { code: 'ABCD2345', token: 'T'.repeat(32) } }
    routes[`POST ${base}/email`] = { message: "If this is an approved Spandan teacher, they'll get the invite in their notifications." }
    routes['DELETE /spandan/api/rooms/r1/cohosts/u2'] = { success: true }
    render(<CohostDialog open roomId="r1" onClose={jest.fn()} />)
    expect(await screen.findByText('Tara')).toBeTruthy()
    expect(screen.getByText('Co-hosts (1/5)')).toBeTruthy()
    routes[`GET ${base}`] = { invite: { code: 'ABCD2345', token: 'T'.repeat(32) }, coHosts: [{ id: 'u2', name: 'Tara', email: 'tara@x.edu' }], requests: [] } // as the server now reports
    fireEvent.click(screen.getByRole('button', { name: 'Create a co-host link' }))
    expect(await screen.findByText('ABCD2345')).toBeTruthy()
    expect(screen.getByLabelText('Co-host link').value).toBe(`http://localhost/spandan/teacher/cohost#${'T'.repeat(32)}`) // token after '#'
    fireEvent.change(screen.getByLabelText("Teacher's email"), { target: { value: 'omar@x.edu' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }))
    expect(await screen.findByText(/they'll get the invite in their notifications/)).toBeTruthy()
    routes[`GET ${base}`] = { invite: { code: 'ABCD2345', token: 'T'.repeat(32) }, coHosts: [], requests: [] } // after the removal
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByText('Tara')).toBeNull())
    expect(mockConfirm).toHaveBeenCalledWith(expect.stringContaining('Tara'), expect.objectContaining({ danger: true }))
  })
})

describe('CohostDialog requests and ended rooms', () => {
  const base = '/spandan/api/rooms/r1/cohost-invite'
  it('lists requests with Approve / Decline', async () => {
    routes[`GET ${base}`] = { invite: null, coHosts: [], requests: [{ id: 'u7', name: 'Ravi', email: 'ravi@x.edu' }, { id: 'u8', name: 'Mala', email: 'mala@x.edu' }] }
    routes['POST /spandan/api/rooms/r1/cohost-requests/u7/approve'] = { success: true }
    routes['POST /spandan/api/rooms/r1/cohost-requests/u8/decline'] = { success: true }
    render(<CohostDialog open roomId="r1" onClose={jest.fn()} />)
    expect(await screen.findByText('Asking to join (2)')).toBeTruthy()
    routes[`GET ${base}`] = { invite: null, coHosts: [], requests: [{ id: 'u7', name: 'Ravi', email: 'ravi@x.edu' }] } // after the decline
    fireEvent.click(screen.getByRole('button', { name: 'Decline Mala' }))
    await waitFor(() => expect(screen.queryByText('Mala')).toBeNull())
    routes[`GET ${base}`] = { invite: null, coHosts: [{ id: 'u7', name: 'Ravi', email: 'ravi@x.edu' }], requests: [] }
    fireEvent.click(screen.getByRole('button', { name: 'Approve Ravi' }))
    expect(await screen.findByText('Co-hosts (1/5)')).toBeTruthy()
  })
  it('an ended room shows only the co-host list with Remove (no new invites)', async () => {
    routes[`GET ${base}`] = { invite: { code: 'ABCD2345', token: 'T'.repeat(32) }, coHosts: [{ id: 'u2', name: 'Tara' }], requests: [] }
    render(<CohostDialog open ended roomId="r1" onClose={jest.fn()} />)
    expect(await screen.findByText('Tara')).toBeTruthy()
    expect(screen.queryByText('Share a link or code')).toBeNull()
    expect(screen.queryByText('Invite by email')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })
})

describe('CohostJoinPage', () => {
  const renderAt = (path) => render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/teacher/cohost" element={<CohostJoinPage />} />
      </Routes>
    </MemoryRouter>
  )
  const P = 'POST /spandan/api/cohost/preview', A = 'POST /spandan/api/cohost/accept'
  it('a personal invite (key after #) joins directly into the console; the key is sent in the body', async () => {
    routes[`${P} ${'K'.repeat(32)}`] = { roomId: 'r1', roomName: 'DBMS Lecture', ownerName: 'Ravi', role: null, needsApproval: false, pending: false, full: false }
    routes[`${A} ${'K'.repeat(32)}`] = { roomId: 'r1', already: false }
    renderAt(`/teacher/cohost#${'K'.repeat(32)}`)
    expect(await screen.findByText('DBMS Lecture')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Join as co-host' }))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/teacher/room/r1'))
    expect(global.fetch.mock.calls.every(([u]) => !String(u).includes('K'.repeat(32)))).toBe(true) // never in a URL
  })
  it('a link/code asks the owner and then waits', async () => {
    routes[`${P} ABCD2345`] = { roomId: 'r1', roomName: 'DBMS Lecture', ownerName: 'Ravi', role: null, needsApproval: true, pending: false, full: false }
    routes[`${A} ABCD2345`] = { roomId: 'r1', pending: true }
    renderAt('/teacher/cohost#ABCD2345')
    fireEvent.click(await screen.findByRole('button', { name: 'Ask to co-host' }))
    expect(await screen.findByText(/Request sent for/)).toBeTruthy()
    expect(screen.getByText(/when they approve or decline/)).toBeTruthy()
    expect(mockNavigate).not.toHaveBeenCalledWith('/teacher/room/r1')
  })
  it('the sidebar page (no key) asks for the code; Continue puts it after #, never in the path', async () => {
    renderAt('/teacher/cohost')
    const input = await screen.findByLabelText('Co-host code')
    expect(input.getAttribute('placeholder')).toBe('e.g. AB12CD34')
    fireEvent.change(input, { target: { value: 'ab12-cd34' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(mockNavigate).toHaveBeenCalledWith('/teacher/cohost#AB12CD34')
    expect(global.fetch.mock.calls.some(([u]) => String(u).includes('/api/cohost'))).toBe(false) // nothing about the code is sent until there is a key
  })
  it('a malformed link does not crash the page (shows the code form)', async () => {
    renderAt('/teacher/cohost#%E0%A4%A')
    expect(await screen.findByLabelText('Co-host code')).toBeTruthy()
  })
  it('invalid keys are explained', async () => {
    routes[`${P} BADCODE1`] = { __status: 404, error: 'This co-host link or code is not valid, or the room has ended' }
    renderAt('/teacher/cohost#BADCODE1')
    expect(await screen.findByText("This invite can't be used")).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/not valid/)
  })
  it('a full room cannot be joined; an existing co-host just opens the room', async () => {
    routes[`${P} FULLROOM`] = { roomId: 'r2', roomName: 'Full', ownerName: 'Ravi', role: null, needsApproval: false, full: true }
    const { unmount } = renderAt('/teacher/cohost#FULLROOM')
    expect(await screen.findByText(/maximum of 5 co-hosts/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Join as co-host' })).toBeNull()
    unmount()
    routes[`${P} MINEMINE`] = { roomId: 'r3', roomName: 'Mine', ownerName: 'Ravi', role: 'cohost', full: false }
    renderAt('/teacher/cohost#MINEMINE')
    fireEvent.click(await screen.findByRole('button', { name: 'Open the room' }))
    expect(mockNavigate).toHaveBeenCalledWith('/teacher/room/r3')
  })
})
