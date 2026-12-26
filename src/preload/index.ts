import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  Channels,
  type ExitInfo,
  type PiApi,
  type PiEvent,
  type RemoteInfo,
  type RemoteOpenedSession,
  type RemotePairRequest,
  type SessionChange,
  type SessionKey
} from '../shared/ipc'

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: PiApi = {
  open: (opts) => ipcRenderer.invoke(Channels.open, opts),
  close: (key) => ipcRenderer.invoke(Channels.close, key),
  send: (key, command, on) => ipcRenderer.invoke(Channels.send, key, command, on),
  onEvent: (cb) => listen<[SessionKey, PiEvent]>(Channels.event, cb),
  onExit: (cb) => listen<[SessionKey, ExitInfo]>(Channels.exit, cb),
  listSessions: () => ipcRenderer.invoke(Channels.listSessions),
  renameSession: (file, name) => ipcRenderer.invoke(Channels.renameSession, file, name),
  deleteSession: (file) => ipcRenderer.invoke(Channels.deleteSession, file),
  archiveSession: (file, archived) => ipcRenderer.invoke(Channels.archiveSession, file, archived),
  onSessionChanged: (cb) => listen<[SessionChange]>(Channels.sessionChanged, cb),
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
  quit: () => ipcRenderer.invoke(Channels.quit),
  getRemote: () => ipcRenderer.invoke(Channels.getRemote),
  onRemote: (cb) => listen<[RemoteInfo]>(Channels.remoteChanged, cb),
  setRemote: (on) => ipcRenderer.invoke(Channels.setRemote, on),
  remotePairingCode: () => ipcRenderer.invoke(Channels.remotePairingCode),
  setRemoteLevel: (level) => ipcRenderer.invoke(Channels.setRemoteLevel, level),
  onRemotePairRequest: (cb) => listen<[RemotePairRequest]>(Channels.remotePairRequest, cb),
  onRemotePairEnded: (cb) => listen<[string]>(Channels.remotePairEnded, cb),
  answerRemotePair: (id, allow) => ipcRenderer.invoke(Channels.answerRemotePair, id, allow),
  removeRemotePhone: (id) => ipcRenderer.invoke(Channels.removeRemotePhone, id),
  onRemoteOpened: (cb) => listen<[RemoteOpenedSession]>(Channels.remoteOpened, cb),
  onDialogSettled: (cb) => listen<[SessionKey, string]>(Channels.dialogSettled, cb),
  onRemoteModel: (cb) => listen<[SessionKey, unknown]>(Channels.remoteModel, cb)
}

contextBridge.exposeInMainWorld('pi', api)
