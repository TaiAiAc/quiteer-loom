import { FlutterError } from './sdk.mjs';

export function serviceEndpoint(input) {
  let uri;
  try { uri = new URL(input); } catch { /* Invalid configuration is handled below. */ }
  if (!uri || !['http:', 'https:', 'ws:', 'wss:'].includes(uri.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname) || !uri.port ||
      uri.username || uri.password || uri.search || uri.hash) {
    throw new FlutterError('INVALID_VM_SERVICE_URI', 'Provide a local Dart VM Service URI from flutter run.');
  }
  uri.protocol = ['https:', 'wss:'].includes(uri.protocol) ? 'wss:' : 'ws:';
  uri.pathname = uri.pathname.replace(/\/+$/, '');
  if (!uri.pathname.endsWith('/ws')) uri.pathname += '/ws';
  return uri;
}

async function withService(uri, inspect, timeoutMs) {
  if (typeof WebSocket !== 'function') {
    throw new FlutterError('WEBSOCKET_UNAVAILABLE', 'Use Node.js 22 or later for VM Service attachment.');
  }
  const socket = new WebSocket(uri);
  const waiting = new Map();
  let nextId = 0;
  let failure;
  const timer = setTimeout(() => disconnect('VM_SERVICE_TIMEOUT', 'The VM Service did not reply in time.'), timeoutMs);
  const disconnected = () => disconnect('VM_SERVICE_UNREACHABLE', 'Could not communicate with the selected VM Service.');
  function disconnect(code, message) {
    failure ??= new FlutterError(code, message);
    for (const request of waiting.values()) request.reject(failure);
    waiting.clear();
  }
  socket.addEventListener('error', disconnected);
  socket.addEventListener('close', disconnected);
  socket.addEventListener('message', ({ data }) => {
    try {
      if (typeof data !== 'string' || data.length > 2 * 1024 * 1024) throw new Error();
      const { id, result, error } = JSON.parse(data);
      const pending = waiting.get(id);
      if (!pending) return;
      waiting.delete(id);
      if (error || !result?.type) {
        pending.reject(new FlutterError('VM_SERVICE_RPC_FAILED', 'The VM Service did not provide the requested data.'));
      } else {
        pending.resolve(result);
      }
    } catch {
      disconnect('VM_SERVICE_BAD_RESPONSE', 'The VM Service returned invalid data.');
    }
  });
  try {
    await new Promise((resolve, reject) => {
      waiting.set('open', { reject });
      socket.addEventListener('open', () => { waiting.delete('open'); resolve(); }, { once: true });
    });
    return await inspect((method, params) => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const requestId = ++nextId;
      waiting.set(requestId, { resolve, reject });
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }));
    }));
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

export async function inspectSession(vmServiceUri, includeErrors, targetDeviceId, timeoutMs = 5_000) {
  if (!vmServiceUri) {
    throw new FlutterError('VM_SERVICE_NOT_CONFIGURED', 'Set vmServiceUri to the VM Service URI printed by the chosen flutter run session.',
      { status: 'not-configured' });
  }
  const uri = serviceEndpoint(vmServiceUri);
  const token = uri.pathname.split('/').slice(1, -1).join('/');
  const redact = text => (token ? text.replaceAll(token, '[redacted]') : text).slice(0, 4000);
  return withService(uri, async rpc => {
    const vm = await rpc('getVM');
    if (vm.type !== 'VM' || !Array.isArray(vm.isolates) ||
        vm.isolates.some(item => typeof item?.id !== 'string' || typeof item?.name !== 'string')) {
      throw new FlutterError('VM_SERVICE_BAD_RESPONSE', 'The selected endpoint did not return a VM isolate list.');
    }
    const entries = vm.isolates.map(({ id, name }) => ({ id, name: redact(name) }))
      .toSorted((a, b) => a.id < b.id ? -1 : Number(a.id > b.id));
    const session = {
      status: 'connected', targetDeviceId: targetDeviceId ?? null,
      version: typeof vm.version === 'string' ? redact(vm.version) : null, isolates: entries,
    };
    if (!includeErrors) return session;
    const errors = [];
    for (const { id, name } of entries) {
      const isolate = await rpc('getIsolate', { isolateId: id });
      if (isolate.type !== 'Isolate') {
        throw new FlutterError('VM_ISOLATE_UNAVAILABLE', 'An isolate exited during inspection. Retry against the current session.');
      }
      if (!isolate.error) continue;
      const { kind, message } = isolate.error;
      if (typeof kind !== 'string' || typeof message !== 'string') {
        throw new FlutterError('VM_SERVICE_BAD_RESPONSE', 'An isolate returned invalid error details.');
      }
      errors.push({ isolateId: id, isolateName: name, kind: redact(kind), message: redact(message) });
    }
    return { status: session.status, coverage: 'current-unhandled-isolate-errors', errors };
  }, timeoutMs);
}
