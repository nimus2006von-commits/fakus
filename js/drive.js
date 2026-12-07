const GSI_SRC = 'https://accounts.google.com/gsi/client';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const CID_KEY = 'zvezek-gcid';

let tokenClient = null;
let accessToken = null;
let tokenExpiresAt = 0;
let gsiLoaded = false;

export function getClientId() {
  return (localStorage.getItem(CID_KEY) || '').trim();
}

export function setClientId(id) {
  localStorage.setItem(CID_KEY, (id || '').trim());
  tokenClient = null;
}

function loadGsi() {
  if (gsiLoaded) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GSI_SRC;
    s.async = true;
    s.onload = () => { gsiLoaded = true; resolve(); };
    s.onerror = () => reject(new Error('Google prijavne skripte ni bilo mogoče naložiti (si na spletu?).'));
    document.head.appendChild(s);
  });
}

function initTokenClient(clientId, cb) {
  return google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPE,
    callback: cb,
  });
}

export function isSignedIn() {
  return !!accessToken && Date.now() < tokenExpiresAt - 30000;
}

export async function ensureToken(interactive = true) {
  const clientId = getClientId();
  if (!clientId) throw new Error('Manjka Google Client ID. Vpiši ga v Nastavitvah.');
  if (isSignedIn()) return accessToken;
  await loadGsi();
  return new Promise((resolve, reject) => {
    const done = (resp) => {
      if (resp.error) {
        reject(new Error(resp.error === 'interaction_required' || resp.error === 'popup_closed'
          ? 'Prijava prekinjena.' : 'Prijava ni uspela: ' + resp.error));
        return;
      }
      accessToken = resp.access_token;
      tokenExpiresAt = Date.now() + (resp.expires_in || 3600) * 1000;
      resolve(accessToken);
    };
    if (!tokenClient || tokenClient._cid !== clientId) {
      tokenClient = initTokenClient(clientId, done);
      tokenClient._cid = clientId;
    } else {
      tokenClient.callback = done;
    }
    try {
      tokenClient.requestAccessToken({ prompt: interactive ? 'consent' : 'none' });
    } catch (e) {
      reject(e);
    }
  });
}

export function signOut() {
  if (accessToken && window.google?.accounts?.oauth2) {
    google.accounts.oauth2.revoke(accessToken, () => {});
  }
  accessToken = null;
  tokenExpiresAt = 0;
}

async function api(url, opts = {}, retry = true) {
  const token = await ensureToken(true);
  const res = await fetch(url, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
      'Authorization': 'Bearer ' + token,
    },
  });
  if (res.status === 401 && retry) {
    accessToken = null;
    return api(url, opts, false);
  }
  return res;
}

export async function list() {
  const res = await api('https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=200&fields=' + encodeURIComponent('files(id,name,size,modifiedTime)'));
  if (!res.ok) throw new Error('Drive seznam: ' + res.status);
  const data = await res.json();
  const map = {};
  for (const f of data.files || []) map[f.name] = f;
  return map;
}

export async function downloadBlob(fileId) {
  const res = await api('https://www.googleapis.com/drive/v3/files/' + fileId + '?alt=media');
  if (!res.ok) throw new Error('Drive prenos: ' + res.status);
  return res.blob();
}

export async function downloadText(fileId) {
  const blob = await downloadBlob(fileId);
  return blob.text();
}

function multipartParts(metadata, data, mimeType) {
  const boundary = 'zvezek' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  const metaJson = JSON.stringify(metadata);
  if (typeof data === 'string') {
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${data}\r\n--${boundary}--`;
    return { body, contentType: `multipart/related; boundary=${boundary}` };
  }
  return { metaJson, boundary, contentType: `multipart/related; boundary=${boundary}`, _bin: data, mime: mimeType };
}

async function buildBody(p) {
  if (p.body !== undefined) return p.body;
  const head = new TextEncoder().encode(
    `--${p.boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${p.metaJson}\r\n` +
    `--${p.boundary}\r\nContent-Type: ${p.mime}\r\n\r\n`
  );
  const tail = new TextEncoder().encode(`\r\n--${p.boundary}--`);
  const buf = await p._bin.arrayBuffer();
  const out = new Uint8Array(head.length + buf.byteLength + tail.length);
  out.set(head, 0);
  out.set(new Uint8Array(buf), head.length);
  out.set(tail, head.length + buf.byteLength);
  return out;
}

export async function upload(name, data, mimeType, existingId = null) {
  const metadata = existingId ? { name } : { name, parents: ['appDataFolder'] };
  const p = multipartParts(metadata, data, mimeType);
  const body = await buildBody(p);
  const url = existingId
    ? 'https://www.googleapis.com/upload/drive/v3/files/' + existingId + '?uploadType=multipart'
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
  const res = await api(url, { method: existingId ? 'PATCH' : 'POST', headers: { 'Content-Type': p.contentType }, body });
  if (!res.ok) throw new Error('Drive nalaganje (' + name + '): ' + res.status);
  return (await res.json()).id;
}

export async function remove(fileId) {
  const res = await api('https://www.googleapis.com/drive/v3/files/' + fileId, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error('Drive brisanje: ' + res.status);
}
