import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import AppDialog from '../components/AppDialog'
import { showAlert, showConfirm, useAppDialogStore } from '../lib/appDialog'

// In-app alert / confirm (lib/appDialog.js + components/AppDialog.jsx) replace the browser's grey
// boxes. They don't freeze the page; callers await the answer.

beforeEach(() => { useAppDialogStore.setState({ queue: [] }) })

describe('showAlert', () => {
  it('shows a titled message and resolves when OK is pressed', async () => {
    render(<AppDialog />)
    let done = false
    act(() => { showAlert('Could not download the CSV.', { title: 'Download failed' }).then(() => { done = true }) })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('Download failed')).toBeInTheDocument()
    expect(screen.getByText('Could not download the CSV.')).toBeInTheDocument()
    expect(screen.getByText('OK')).toHaveFocus()
    await act(async () => { fireEvent.click(screen.getByText('OK')) })
    expect(done).toBe(true)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('falls back to a default title, and Escape closes it', async () => {
    render(<AppDialog />)
    let done = false
    act(() => { showAlert('Oops').then(() => { done = true }) })
    expect(screen.getByText('Something went wrong')).toBeInTheDocument()
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(done).toBe(true)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('queues several messages and shows them one at a time', async () => {
    render(<AppDialog />)
    act(() => { showAlert('First'); showAlert('Second') })
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(screen.queryByText('Second')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByText('OK')) })
    expect(screen.getByText('Second')).toBeInTheDocument()
  })
})

describe('showConfirm', () => {
  const ask = (opts) => {
    let answer
    act(() => { showConfirm('This can\'t be undone.', opts).then((v) => { answer = v }) })
    return () => answer
  }

  it('resolves true only for the action button', async () => {
    render(<AppDialog />)
    const answer = ask({ title: 'Delete this room?', confirmLabel: 'Delete room', danger: true })
    expect(screen.getByText('Delete this room?')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByText('Delete room')) })
    expect(answer()).toBe(true)
  })

  it.each([
    ['Cancel', () => fireEvent.click(screen.getByText('Cancel'))],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['a click outside', () => fireEvent.click(screen.getByRole('alertdialog'))]
  ])('resolves false for %s', async (_, act_) => {
    render(<AppDialog />)
    const answer = ask({ confirmLabel: 'Delete room', danger: true })
    await act(async () => { act_() })
    expect(answer()).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a dangerous action makes Cancel the focused default', () => {
    render(<AppDialog />)
    ask({ confirmLabel: 'Delete room', danger: true })
    expect(screen.getByText('Cancel')).toHaveFocus()
  })

  it('Escape is taken by the dialog, not by a pop-up underneath it', async () => {
    const underneath = jest.fn()
    window.addEventListener('keydown', underneath)
    render(<AppDialog />)
    ask({})
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(underneath).not.toHaveBeenCalled()
    window.removeEventListener('keydown', underneath)
  })
})
