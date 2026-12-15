'use strict';
/**
 * 预加载脚本：只把白名单内的接口暴露给界面
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = [
  'app:info', 'settings:get', 'settings:set', 'shell:open', 'shell:openPath', 'shell:showItem',
  'dialog:pickFolder', 'dialog:pickFile', 'dialog:saveText',
  'auth:state', 'auth:refresh', 'ai:get', 'ai:save', 'ai:test', 'backup:estimate', 'backup:create', 'backup:inspect', 'backup:cancelRestore', 'backup:restore', 'backup:result',
  'projects:list', 'projects:save', 'eco:list', 'eco:describe', 'deps:list', 'deps:plan', 'deps:install', 'deps:cancel', 'deps:uninstall', 'deps:setPath', 'deps:needed', 'deps:baseStatus', 'deps:ensureBase', 'driver:status', 'driver:repair', 'deps:log', 'projects:remove', 'projects:archive', 'projects:detect', 'projects:wiringCheck', 'projects:trust', 'wiring:netlist', 'wiring:fromProject', 'wiring:boards', 'wiring:merge', 'projects:vision',
  'projects:openKeil', 'projects:lint', 'projects:build', 'projects:defaultDir',
  'chats:list', 'chats:get', 'chats:new', 'chats:delete', 'chats:update',
  'engine:send', 'engine:stop', 'engine:compact', 'chats:toProject', 'chats:nudgeDismiss', 'unattended:start', 'la:status', 'la:list', 'la:import', 'la:capture', 'la:load', 'la:decode', 'unattended:stop', 'unattended:get', 'chats:move', 'chats:autopilot', 'upload:ingest', 'chats:rate', 'hub:downloads', 'space:roots', 'space:list', 'space:preview', 'space:rename', 'space:mkdir', 'space:move', 'space:search', 'space:import', 'space:trash', 'space:reveal', 'space:open', 'sched:list', 'sched:save', 'sched:remove', 'sched:toggle', 'sched:runNow', 'engine:submit', 'engine:inputs', 'engine:inputEdit', 'engine:inputRemove', 'engine:inputPromote', 'engine:setWorkDir', 'engine:workDir', 'engine:queueClear', 'engine:queueResume', 'perm:list', 'perm:revoke', 'perm:grant', 'projperm:list', 'projperm:revoke', 'planlog:list', 'assets:list', 'assets:removeLocal', 'ws:info', 'ws:list', 'ws:read', 'ws:open', 'engine:running', 'engine:permission', 'engine:ask', 'engine:undo', 'engine:diff', 'engine:summarize', 'engine:hardware',
  'serial:list', 'serial:open', 'serial:close', 'serial:write', 'serial:status', 'serial:log', 'serial:clear', 'serial:signals',
  'kb:chips', 'kb:chip', 'kb:chipCaps', 'kb:find', 'kb:file', 'drivers:list', 'modules:catalog', 'drivers:files', 'drivers:install',
  'context:get', 'context:op', 'context:export',
  'checkpoint:plan', 'checkpoint:restore', 'checkpoint:diff', 'tasks:list', 'tasks:get', 'modes:list', 'env:check', 'perf:longtask', 'perf:summary', 'diag:health', 'diag:map', 'diag:probe', 'tpl:list', 'tpl:preview', 'tpl:deps', 'tpl:create', 'tpl:saveCustom', 'tpl:remove', 'tpl:markVerified', 'snap:list', 'snap:diff', 'hw:check', 'evidence:list', 'diag:snapshot', 'diag:latest', 'diag:record', 'serial:anomalies', 'tests:get', 'tests:save', 'tests:remove', 'tests:run', 'tests:manual', 'reports:types', 'reports:generate', 'reports:saveToProject', 'reports:pdf', 'reports:docx', 'docs:pick', 'docs:read', 'docs:asset', 'docs:recent', 'docs:addToProject', 'docs:project', 'docs:index', 'docs:indexed', 'docs:ocrPage', 'select:data', 'pins:apply', 'cases:list', 'cases:fromDiag', 'cases:update', 'cases:remove', 'cases:get', 'cases:similar', 'cases:validate', 'cases:save', 'cases:declineSave', 'cases:promptState', 'cases:markSaved', 'cases:setStatus', 'cases:notAccurate', 'chippacks:list', 'debug:status', 'debug:start', 'debug:control', 'debug:break', 'debug:inspect', 'debug:stop', 'rtt:start', 'rtt:stop', 'chippacks:status', 'chippacks:install', 'chippacks:cancel', 'chippacks:uninstall', 'stats:mine', 'stats:clearLocal',
  'online:packs', 'online:installPack', 'packs:detail', 'packs:tasks', 'packs:start', 'packs:pause', 'packs:resume', 'packs:cancel', 'packs:openKeil', 'packs:reveal', 'online:libs', 'online:installLib', 'keil:find', 'keil:discover', 'keil:cancel', 'keil:setManual',
];
const EVENTS = ['engine:event', 'serial:data', 'serial:tx', 'serial:status', 'serial:error', 'download:progress', 'theme:changed', 'context:changed', 'serial:anomaly', 'tests:progress', 'deps:progress', 'deps:base', 'serial:mark', 'engine:inputs', 'engine:perms', 'keil:progress', 'packs:task', 'backup:progress', 'chippacks:progress', 'debug:status', 'app:openChat', 'chats:changed', 'schedule:ran'];

contextBridge.exposeInMainWorld('zc', {
  /** 1.21.0：拖入 / 选择的文件在本机的路径（Electron 32 起 File.path 不再可用） */
  pathOf(file) { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  async call(ch, ...args) {
    if (!INVOKE.includes(ch)) throw new Error('blocked: ' + ch);
    const r = await ipcRenderer.invoke(ch, ...args);
    if (!r.ok) {
      // contextBridge 传递 Error 时会丢掉 code / detail 等自定义属性：改为返回普通对象，由界面的 Z.call 还原成 Error
      return { __zcError: true, message: r.error, code: r.code, detail: r.detail };
    }
    return r.data;
  },
  on(ch, fn) {
    if (!EVENTS.includes(ch)) throw new Error('blocked: ' + ch);
    const h = (_e, d) => fn(d);
    ipcRenderer.on(ch, h);
    return () => ipcRenderer.removeListener(ch, h);
  },
});
