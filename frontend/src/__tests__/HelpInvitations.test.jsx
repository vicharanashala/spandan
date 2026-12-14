import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { notificationApi } from '../lib/api'
import useHelpStore from '../stores/helpStore'

let mockUser = { _id: 's1', role: 'student', name: 'Student One' }
let mockAuthed = true
jest.mock('../stores/authStore', () => () => ({
  user: mockAuthed ? mockUser : null,
  isAuthenticated: mockAuthed
}))

jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false }))
jest.mock('../stores/tourStore', () => ({ __esModule: true, default: (sel) => sel({ start: jest.fn() }) }))

const mockSocket = {
  on: jest.fn(),
  off: jest.fn(),
  emit: jest.fn()
}
jest.mock('../stores/socketStore', () => () => ({ socket: mockSocket }))

jest.mock('../lib/api', () => ({
  notificationApi: {
    getAll: jest.fn(),
    accept: jest.fn(),
    decline: jest.fn()
  }
}))

import NotificationBell from '../components/NotificationBell'

const mount = (path = '/student') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <NotificationBell />
    </MemoryRouter>
  )

beforeEach(() => {
  useHelpStore.setState({ isOpen: false, sectionId: null })
  mockUser = { _id: 's1', role: 'student', name: 'Student One' }
  mockAuthed = true
  mockSocket.on.mockClear()
  mockSocket.off.mockClear()
  notificationApi.getAll.mockReset()
  notificationApi.accept.mockReset()
  notificationApi.decline.mockReset()
})

describe('Header Bell → Class invitations live UI & unread status', () => {
  it('renders unread badge on NotificationBell when student has pending invitations, hides badge when 0', async () => {
    notificationApi.getAll.mockResolvedValueOnce({
      notifications: [
        {
          _id: 'n1',
          class: { _id: 'c1', name: 'Data Structures', code: 'CS101', isActive: true },
          teacher: { name: 'Prof Smith' },
          createdAt: new Date().toISOString()
        }
      ]
    })

    const { rerender } = mount('/student')

    await waitFor(() => {
      expect(screen.getByTestId('notifications-bell-badge')).toBeInTheDocument()
    })

    // Now when count is 0
    notificationApi.getAll.mockResolvedValueOnce({ notifications: [] })
    act(() => {
      window.dispatchEvent(new CustomEvent('spandan:notifications-changed'))
    })

    await waitFor(() => {
      expect(screen.queryByTestId('notifications-bell-badge')).toBeNull()
    })
  })

  it('never renders NotificationBell for teachers', async () => {
    mockUser = { _id: 't1', role: 'teacher', name: 'Teacher One' }
    notificationApi.getAll.mockResolvedValueOnce({
      notifications: [{ _id: 'n1' }]
    })

    mount('/teacher')

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Notifications' })).toBeNull()
    })
  })

  it('renders live invitation panel with Accept and Decline when opening Class invitations', async () => {
    notificationApi.getAll.mockResolvedValue({
      notifications: [
        {
          _id: 'n1',
          class: { _id: 'c1', name: 'Algorithms', code: 'ALG202', isActive: true },
          teacher: { name: 'Dr. Turing' },
          createdAt: new Date().toISOString()
        }
      ]
    })

    mount('/student')

    // Click ⓘ to open Help
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeInTheDocument()

    // Nav list should show unread badge
    await waitFor(() => {
      expect(screen.getByTestId('bell-panel-badge')).toHaveTextContent('1')
    })

    // Click "Class invitations (Notifications)" in the sidebar
    fireEvent.click(screen.getByRole('button', { name: /Class invitations/ }))

    // Right pane must display the live invitation item with instructor, class name, code, Accept, Decline
    await waitFor(() => {
      expect(screen.getByText('Dr. Turing')).toBeInTheDocument()
      expect(screen.getByText('Algorithms')).toBeInTheDocument()
      expect(screen.getByText('ALG202')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Accept/ })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Decline/ })).toBeInTheDocument()
    })

    // Must NOT display the old long help article body
    expect(screen.queryByText(/When a teacher invites you to join their class by email, an invitation appears on your Notifications page/)).toBeNull()
  })

  it('renders "No class invitations right now." when empty', async () => {
    notificationApi.getAll.mockResolvedValue({ notifications: [] })

    mount('/student')

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    fireEvent.click(screen.getByRole('button', { name: /Class invitations/ }))

    await waitFor(() => {
      expect(screen.getByTestId('help-invite-empty')).toHaveTextContent('No class invitations right now.')
    })
  })

  it('allows Accept without leaving Help modal, updates list and badge', async () => {
    let currentList = [
      {
        _id: 'n1',
        class: { _id: 'c1', name: 'Machine Learning', code: 'ML401', isActive: true },
        teacher: { name: 'Prof Ng' },
        createdAt: new Date().toISOString()
      }
    ]
    notificationApi.getAll.mockImplementation(() => Promise.resolve({ notifications: currentList }))
    notificationApi.accept.mockImplementation((id) => {
      currentList = currentList.filter(n => n._id !== id)
      return Promise.resolve({ success: true })
    })

    mount('/student')

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    fireEvent.click(screen.getByRole('button', { name: /Class invitations/ }))

    await waitFor(() => {
      expect(screen.getByText('Machine Learning')).toBeInTheDocument()
    })

    // Click Accept
    fireEvent.click(screen.getByRole('button', { name: /Accept/ }))

    await waitFor(() => {
      expect(notificationApi.accept).toHaveBeenCalledWith('n1')
      expect(screen.getByTestId('help-invite-success')).toHaveTextContent(/Enrolled in Machine Learning successfully!/)
      expect(screen.queryByText('Machine Learning')).toBeNull()
      expect(screen.queryByTestId('help-invite-badge')).toBeNull()
    })
  })

  it('allows Decline without leaving Help modal, updates list and badge', async () => {
    let currentList = [
      {
        _id: 'n2',
        class: { _id: 'c2', name: 'Calculus', code: 'MATH101', isActive: true },
        teacher: { name: 'Prof Newton' },
        createdAt: new Date().toISOString()
      }
    ]
    notificationApi.getAll.mockImplementation(() => Promise.resolve({ notifications: currentList }))
    notificationApi.decline.mockImplementation((id) => {
      currentList = currentList.filter(n => n._id !== id)
      return Promise.resolve({ success: true })
    })

    mount('/student')

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    fireEvent.click(screen.getByRole('button', { name: /Class invitations/ }))

    await waitFor(() => {
      expect(screen.getByText('Calculus')).toBeInTheDocument()
    })

    // Click Decline
    fireEvent.click(screen.getByRole('button', { name: /Decline/ }))

    await waitFor(() => {
      expect(notificationApi.decline).toHaveBeenCalledWith('n2')
      expect(screen.getByTestId('help-invite-success')).toHaveTextContent('Invitation declined.')
      expect(screen.queryByText('Calculus')).toBeNull()
      expect(screen.queryByTestId('help-invite-badge')).toBeNull()
    })
  })
})
