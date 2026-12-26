import Foundation

/// The code changes of the demo's sessions. The first are the approved screen's.
extension DemoData {
    static func changes(_ session: String) -> [RemoteFileChange] {
        switch session {
        case liveID:
            [file("src/chill.ts", "i-4", chill), file("src/chill.test.ts", "i-4-test", added(chillTest, from: 20))]
        case "demo-2":
            [file("src/forecast.ts", "j-2", added(forecast, from: 1)), file("src/forecast.test.ts", "j-3", added(forecastTest, from: 1))]
        case photoID:
            [file("styles/code.css", "k-edit", theme)]
        default:
            []
        }
    }

    private static func file(_ path: String, _ item: String, _ lines: [RemoteDiffLine]) -> RemoteFileChange {
        RemoteFileChange(path: path, added: lines.count { $0.kind == "add" }, removed: lines.count { $0.kind == "del" },
                         edits: [.init(item: item, lines: lines)], cut: nil)
    }

    private static func added(_ lines: [String], from first: Int) -> [RemoteDiffLine] {
        lines.enumerated().map { RemoteDiffLine(kind: "add", n: first + $0, text: $1) }
    }

    private static func text(_ s: String) -> [String] { s.components(separatedBy: "\n") }

    private static let chill: [RemoteDiffLine] = [
        .init(kind: "same", n: 11, text: "export function windChill("),
        .init(kind: "same", n: 12, text: "  tempC: number,"),
        .init(kind: "same", n: 13, text: "  windKmh: number"),
        .init(kind: "same", n: 14, text: "): number {"),
        .init(kind: "del", n: 15, text: "  const v = windKmh ** 0.16"),
        .init(kind: "add", n: 15, text: "  // The formula starts at 5 km/h."),
        .init(kind: "add", n: 16, text: "  if (windKmh < 5) return tempC"),
        .init(kind: "add", n: 17, text: ""),
        .init(kind: "add", n: 18, text: "  const v = windKmh ** 0.16")
    ]

    private static let theme: [RemoteDiffLine] = [
        .init(kind: "same", n: 3, text: "pre {"),
        .init(kind: "del", n: 4, text: "  background: #f6f8fa;"),
        .init(kind: "del", n: 5, text: "  color: #24292f;"),
        .init(kind: "add", n: 4, text: "  background: var(--code-bg);"),
        .init(kind: "add", n: 5, text: "  color: var(--code-text);"),
        .init(kind: "same", n: 6, text: "  border-radius: 8px;"),
        .init(kind: "same", n: 7, text: "}"),
        .init(kind: "same", n: 31, text: ".copy {"),
        .init(kind: "add", n: 32, text: "  color: var(--code-text);"),
        .init(kind: "same", n: 33, text: "  position: absolute;")
    ]

    private static let chillTest = text("""
    describe('light wind', () => {
      it.each([0, 4.9])(
        'keeps the air temp at %s',
        (wind) => {
          expect(windChill(-3, wind))
            .toBe(-3)
        }
      )

      it('applies from 5 km/h', () => expect(windChill(-3, 5)).toBeLessThan(-3))
    })
    """)

    static let forecast = text("""
    import { fetchJson } from './http'
    import { windChill } from './chill'

    export interface Day {
      date: string
      low: number
      high: number
      wind: number
    }

    interface Reply {
      daily: {
        time: string[]
        temperature_2m_min: number[]
        temperature_2m_max: number[]
        wind_speed_10m_max: number[]
      }
    }

    /** The next five days for a place, the first one today. */
    export async function forecast(latitude: number, longitude: number): Promise<Day[]> {
      const { daily } = await fetchJson<Reply>('/v1/forecast', { latitude, longitude, forecast_days: 5 })
      return daily.time.map((date, i) => ({
        date,
        low: daily.temperature_2m_min[i],
        high: daily.temperature_2m_max[i],
        wind: daily.wind_speed_10m_max[i]
      }))
    }

    export function line(day: Day): string {
      const feels = Math.round(windChill(day.low, day.wind))
      return `${day.date}  ${day.low}° to ${day.high}°, feels like ${feels}°`
    }
    """)

    static let forecastTest = text("""
    import { expect, it, vi } from 'vitest'
    import { forecast, line } from './forecast'

    vi.mock('./http', () => ({
      fetchJson: async () => ({
        daily: {
          time: ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09'],
          temperature_2m_min: [-3, -1, 0, 2, 4],
          temperature_2m_max: [2, 3, 5, 6, 9],
          wind_speed_10m_max: [20, 4, 12, 9, 15]
        }
      })
    }))

    it('has five days', async () => {
      expect(await forecast(52.4, 4.9)).toHaveLength(5)
    })

    it('says how cold it feels', async () => {
      const [first] = await forecast(52.4, 4.9)
      expect(line(first)).toContain('feels like -9°')
    })
    """)
}
