import { filterTopicsByPlaybackTime, VIDEO_TOPIC_SEGMENT_MS } from '../components/KeyTopicsPanel'

describe('filterTopicsByPlaybackTime', () => {
  const topics = [
    { segmentNumber: 2, keywords: ['Energy'] },
    { segmentNumber: 1, keywords: ['Force'] },
    { segmentNumber: 0, keywords: ['Motion'] }
  ]

  it('shows only segments at or before the current playhead in recorded Video Mode', () => {
    expect(filterTopicsByPlaybackTime(topics, 0, { isVideoMode: true }).map(t => t.segmentNumber)).toEqual([0])
    expect(filterTopicsByPlaybackTime(topics, VIDEO_TOPIC_SEGMENT_MS - 1, { isVideoMode: true }).map(t => t.segmentNumber)).toEqual([0])
    expect(filterTopicsByPlaybackTime(topics, VIDEO_TOPIC_SEGMENT_MS, { isVideoMode: true }).map(t => t.segmentNumber)).toEqual([1, 0])
    expect(filterTopicsByPlaybackTime(topics, VIDEO_TOPIC_SEGMENT_MS * 2, { isVideoMode: true }).map(t => t.segmentNumber)).toEqual([2, 1, 0])
  })

  it('hides later segments again when rewinding', () => {
    const forward = filterTopicsByPlaybackTime(topics, VIDEO_TOPIC_SEGMENT_MS * 2 + 5000, { isVideoMode: true })
    expect(forward.map(t => t.segmentNumber)).toEqual([2, 1, 0])

    const rewound = filterTopicsByPlaybackTime(topics, VIDEO_TOPIC_SEGMENT_MS + 1000, { isVideoMode: true })
    expect(rewound.map(t => t.segmentNumber)).toEqual([1, 0])
  })

  it('shows all topics for live mic lectures, live streams, and ended rooms (Room History)', () => {
    expect(filterTopicsByPlaybackTime(topics, 0, { isVideoMode: false })).toHaveLength(3)
    expect(filterTopicsByPlaybackTime(topics, 0, { isVideoMode: true, isLiveStream: true })).toHaveLength(3)
    expect(filterTopicsByPlaybackTime(topics, 0, { isVideoMode: true, isEnded: true })).toHaveLength(3)
  })
})
