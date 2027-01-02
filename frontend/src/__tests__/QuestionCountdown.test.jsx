import React from 'react'
import { render, screen, act } from '@testing-library/react'
import QuestionCountdown, { secondsLeft } from '../components/QuestionCountdown'

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

describe('secondsLeft', () => {
  it('whole seconds up, never below 0', () => {
    expect(secondsLeft(10_000, 0)).toBe(10)
    expect(secondsLeft(10_000, 100)).toBe(10)   // 9.9 s shows 10, like the old counter's first second
    expect(secondsLeft(10_000, 1000)).toBe(9)
    expect(secondsLeft(10_000, 10_000)).toBe(0)
    expect(secondsLeft(10_000, 99_000)).toBe(0)
    expect(secondsLeft(null)).toBe(0)
  })
})

describe('QuestionCountdown', () => {
  it('counts down each second and calls onExpire exactly once at 0', () => {
    const onExpire = jest.fn()
    render(<QuestionCountdown deadlineAt={Date.now() + 3000} onExpire={onExpire} color="#000" />)
    const shown = () => screen.getByTestId('question-countdown').textContent
    expect(shown()).toBe('3')
    act(() => { jest.advanceTimersByTime(1000) })
    expect(shown()).toBe('2')
    act(() => { jest.advanceTimersByTime(1000) })
    expect(shown()).toBe('1')
    expect(onExpire).not.toHaveBeenCalled()
    act(() => { jest.advanceTimersByTime(1000) })
    expect(shown()).toBe('0')
    expect(onExpire).toHaveBeenCalledTimes(1)
    act(() => { jest.advanceTimersByTime(5000) })
    expect(onExpire).toHaveBeenCalledTimes(1)
  })

  it('stays right when the browser skips ticks (background tab): follows the clock, not a tick count', () => {
    render(<QuestionCountdown deadlineAt={Date.now() + 30_000} onExpire={() => {}} color="#000" />)
    // Pretend the tab slept 12 s: the clock moved but no interval ran.
    jest.setSystemTime(Date.now() + 12_000)
    act(() => { jest.advanceTimersByTime(250) })
    expect(screen.getByTestId('question-countdown').textContent).toBe('18')
  })

  it('a new deadline restarts it; unmount stops the interval', () => {
    const onExpire = jest.fn()
    const { rerender, unmount } = render(<QuestionCountdown deadlineAt={Date.now() + 2000} onExpire={onExpire} color="#000" />)
    rerender(<QuestionCountdown deadlineAt={Date.now() + 10_000} onExpire={onExpire} color="#000" />)
    act(() => { jest.advanceTimersByTime(3000) })
    expect(screen.getByTestId('question-countdown').textContent).toBe('7')
    expect(onExpire).not.toHaveBeenCalled()
    unmount()
    act(() => { jest.advanceTimersByTime(20_000) })
    expect(onExpire).not.toHaveBeenCalled()
  })
})
