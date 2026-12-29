import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'

// Teacher dashboard cards come from ONE summary request (the page used to make two requests per room,
// one after the other, so it got slower with every room).

jest.mock('../config.js', () => ({ API_URL: '/spandan/api', BASE_PATH: '/spandan', SOCKET_URL: '' }))
const mockAuth = { token: 'tok', isAuthenticated: true, user: { _id: 't1', name: 'Asha', role: 'teacher', tourSeen: { 'research-notice': 'x', dashboard: 'x' } }, updateUser: jest.fn() }
jest.mock('../stores/authStore', () => {
  const hook = () => mockAuth
  hook.getState = () => mockAuth
  return { __esModule: true, default: hook }
})
const mockRoomStore = { rooms: [], currentRoom: null, isLoading: false, error: null, fetchRooms: jest.fn(), createRoom: jest.fn(), setAuthToken: jest.fn() }
jest.mock('../stores/roomStore', () => {
  const hook = () => mockRoomStore
  hook.getState = () => mockRoomStore
  return { __esModule: true, default: hook }
})
jest.mock('../stores/socketStore', () => {
  const hook = () => ({ isConnected: true })
  hook.getState = () => ({ isConnected: true })
  return { __esModule: true, default: hook }
})
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false, useMediaQuery: () => false }))

import { MemoryRouter } from 'react-router-dom'
import DashboardPage from '../pages/DashboardPage'

const renderPage = () => render(<MemoryRouter><DashboardPage /></MemoryRouter>)

describe('Dashboard stat cards', () => {
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, stats: { totalRooms: 120, activeRooms: 2, totalPolls: 960, totalResponses: 43210 } })
    }))
  })

  it('makes a single summary request, with no per-room calls', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('960')).toBeInTheDocument())
    // The header's notification bell loads its own list; every other request is the one summary call
    const calls = global.fetch.mock.calls.filter((c) => !String(c[0]).includes('/api/notifications'))
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('/spandan/api/rooms/stats/summary')
    expect(calls[0][1].headers.Authorization).toBe('Bearer tok')
  })

  it('shows the four totals from the summary', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('120')).toBeInTheDocument())
    expect(screen.getByText('118 ended')).toBeInTheDocument()
    expect(screen.getByText('8 per room')).toBeInTheDocument()
    expect(screen.getByText((43210).toLocaleString())).toBeInTheDocument()
  })

  it('keeps the zero cards if the summary request fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }))
    renderPage()
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(screen.queryByText('NaN')).not.toBeInTheDocument()
    spy.mockRestore()
  })
})
