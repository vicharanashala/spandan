import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import ConfirmDialog from '../components/ConfirmDialog'

const props = (over = {}) => ({
  open: true,
  title: 'End this class?',
  message: 'This ends the class.',
  cancelLabel: 'Keep teaching',
  confirmLabel: 'End class',
  danger: true,
  onCancel: jest.fn(),
  onConfirm: jest.fn(),
  ...over
})

describe('ConfirmDialog', () => {
  it('renders nothing when closed', () => {
    render(<ConfirmDialog {...props({ open: false })} />)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows the title and message, with the safe choice focused', () => {
    render(<ConfirmDialog {...props()} />)
    expect(screen.getByRole('alertdialog', { name: 'End this class?' })).toBeInTheDocument()
    expect(screen.getByText('This ends the class.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep teaching' })).toHaveFocus()
  })

  it('confirms only from the confirm button', () => {
    const p = props()
    render(<ConfirmDialog {...p} />)
    fireEvent.click(screen.getByRole('button', { name: 'End class' }))
    expect(p.onConfirm).toHaveBeenCalledTimes(1)
    expect(p.onCancel).not.toHaveBeenCalled()
  })

  it('cancels on the cancel button, Escape, or a click outside', () => {
    const p = props()
    render(<ConfirmDialog {...p} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep teaching' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByRole('alertdialog'))
    expect(p.onCancel).toHaveBeenCalledTimes(3)
    expect(p.onConfirm).not.toHaveBeenCalled()
  })
})
