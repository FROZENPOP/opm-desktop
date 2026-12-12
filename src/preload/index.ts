import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { Channels, type ExitInfo, type PiApi, type PiEvent, type SessionKey } from '../shared/ipc'

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: PiApi = {
  open: (opts) => ipcRenderer.invoke(Channels.open, opts),
  close: (key) => ipcRenderer.invoke(Channels.close, key),
  send: (key, command) => ipcRenderer.invoke(Channels.send, key, command),
  onEvent: (cb) => listen<[SessionKey, PiEvent]>(Channels.event, cb),
  onExit: (cb) => listen<[SessionKey, ExitInfo]>(Channels.exit, cb),
  listSessions: () => ipcRenderer.invoke(Channels.listSessions),
  renameSession: (file, name) => ipcRenderer.invoke(Channels.renameSession, file, name),
  deleteSession: (file) => ipcRenderer.invoke(Channels.deleteSession, file),
  moveSession: (file, cwd) => ipcRenderer.invoke(Channels.moveSession, file, cwd),
  pickFolder: () => ipcRenderer.invoke(Channels.pickFolder),
  readFile: (key, path) => ipcRenderer.invoke(Channels.readFile, key, path),
  readImage: (key, path) => ipcRenderer.invoke(Channels.readImage, key, path),
  respondExtensionUi: (key, response) => ipcRenderer.invoke(Channels.respondExtensionUi, key, response),
  voiceStatus: () => ipcRenderer.invoke(Channels.voiceStatus),
  transcribe: (wav) => ipcRenderer.invoke(Channels.transcribe, wav),
  getEnvironment: (key) => ipcRenderer.invoke(Channels.getEnvironment, key),
  onFocusSession: (cb) => listen<[SessionKey]>(Channels.focusSession, cb),
  getTheme: () => ipcRenderer.invoke(Channels.getTheme),
  setTheme: (mode) => ipcRenderer.invoke(Channels.setTheme, mode),
  getInstructions: () => ipcRenderer.invoke(Channels.getInstructions),
  setInstructions: (text) => ipcRenderer.invoke(Channels.setInstructions, text),
  loadInstructionsFile: () => ipcRenderer.invoke(Channels.loadInstructionsFile),
  saveHtmlDialog: (name) => ipcRenderer.invoke(Channels.saveHtmlDialog, name),
  showInFolder: (path) => ipcRenderer.invoke(Channels.showInFolder, path),
  copyText: (text) => ipcRenderer.invoke(Channels.copyText, text),
  quit: () => ipcRenderer.invoke(Channels.quit)
}

contextBridge.exposeInMainWorld('pi', api)
