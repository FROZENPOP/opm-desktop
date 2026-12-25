#!/usr/bin/env node
// Between the phone and a real OPM Desktop: passes everything on, and once, when the phone asks for a stop, lets the
// request through and cuts the phone off before the answer. For RealHostTests (ios/README.md).
//
//   node test/fake-remote/lost-stop.mjs <port of OPM Desktop> <port to listen on>
import { connect, createServer } from 'node:net'

const [to, port] = process.argv.slice(2).map(Number)
let cut = false

/** The text of each whole WebSocket frame in `data` that a client sent, unmasked. A small request is one frame. */
function* texts(data) {
  for (let at = 0; at + 6 <= data.length; ) {
    let size = data[at + 1] & 0x7f
    let mask = at + 2
    if (size === 127) return
    if (size === 126) {
      size = data.readUInt16BE(mask)
      mask += 2
    }
    const start = mask + 4
    if (start + size > data.length) return
    if ((data[at] & 0x0f) === 1) yield Buffer.from(data.subarray(start, start + size).map((b, i) => b ^ data[mask + (i % 4)])).toString('utf8')
    at = start + size
  }
}

const isStop = (text) => {
  try {
    return JSON.parse(text).t === 'stop'
  } catch {
    return false
  }
}

createServer((phone) => {
  const computer = connect(to, '127.0.0.1')
  let open = false // past the HTTP upgrade, which comes first
  phone.on('data', (data) => {
    const stop = open && !cut && [...texts(data)].some(isStop)
    open = true
    if (stop) {
      cut = true
      computer.unpipe(phone)
      computer.resume()
      computer.write(data)
      phone.destroy()
      // The computer hears of it only after it has done what was asked.
      setTimeout(() => computer.destroy(), 1000)
      process.stdout.write('cut off at the stop\n')
    } else computer.write(data)
  })
  computer.pipe(phone)
  phone.on('close', () => cut || computer.destroy())
  computer.on('close', () => phone.destroy())
  phone.on('error', () => {})
  computer.on('error', () => {})
}).listen(port, '127.0.0.1', () => process.stdout.write('ready\n'))
