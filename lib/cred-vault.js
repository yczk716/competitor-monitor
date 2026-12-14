/**
 * lib/cred-vault.js —— 本地加密凭据托管库（AES-256-GCM，零外部依赖）
 *
 * 用于保存七麦账号密码，支持：
 *   - 界面「一键重登」
 *   - 采集/保活检测到登录态失效时自动触发原生密码重登
 *
 * 密钥存放在 runtime/.vault.key（0600），密文存放在 runtime/credentials.enc.json（0600）。
 * 任何接口都不返回明文密码，仅返回脱敏后的账号名（saved_user_masked）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME_DIR = path.join(ROOT, 'runtime');
const KEY_FILE = path.join(RUNTIME_DIR, '.vault.key');
const VAULT_FILE = path.join(RUNTIME_DIR, 'credentials.enc.json');

function ensureKey() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  try {
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
      const buf = Buffer.from(hex, 'hex');
      if (buf.length === 32) return buf;
    }
  } catch (e) { /* regenerate below */ }
  const key = crypto.randomBytes(32);
  const tmp = KEY_FILE + '.tmp';
  fs.writeFileSync(tmp, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, KEY_FILE);
  try { fs.chmodSync(KEY_FILE, 0o600); } catch (_) { /* ignore on win32 */ }
  return key;
}

function readVault() {
  try {
    const raw = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    return {};
  }
}

function writeVault(obj) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const tmp = VAULT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, VAULT_FILE);
  try { fs.chmodSync(VAULT_FILE, 0o600); } catch (_) { /* ignore on win32 */ }
}

function keyOf(source, accountId) {
  return `${String(source || '').trim().toLowerCase()}:${String(accountId || '').trim()}`;
}

function maskUser(user) {
  const s = String(user || '').trim();
  if (!s) return '';
  if (s.includes('@')) {
    const [name, domain] = s.split('@');
    const head = name.slice(0, Math.min(2, name.length));
    return `${head}***@${domain}`;
  }
  if (s.length >= 7) {
    return s.slice(0, 3) + '****' + s.slice(-4);
  }
  if (s.length >= 3) {
    return s.slice(0, 1) + '***' + s.slice(-1);
  }
  return '***';
}

function saveCred(source, accountId, user, pass) {
  const u = String(user || '').trim();
  const p = String(pass || '');
  if (!u || !p) return false;
  const key = ensureKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const payload = JSON.stringify({ user: u, pass: p, updated_at: new Date().toISOString() });
  const enc = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const vault = readVault();
  vault[keyOf(source, accountId)] = {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: enc.toString('hex'),
    user_masked: maskUser(u),
    updated_at: new Date().toISOString(),
  };
  writeVault(vault);
  return true;
}

function getCred(source, accountId) {
  const vault = readVault();
  const rec = vault[keyOf(source, accountId)];
  if (!rec || !rec.iv || !rec.tag || !rec.data) return null;
  try {
    const key = ensureKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(rec.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(rec.tag, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(rec.data, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    const obj = JSON.parse(plain);
    if (!obj || !obj.user || !obj.pass) return null;
    return obj;
  } catch (e) {
    return null;
  }
}

function hasCred(source, accountId) {
  const vault = readVault();
  const rec = vault[keyOf(source, accountId)];
  if (!rec || !rec.data) {
    return { saved: false, user_masked: '', updated_at: null };
  }
  return {
    saved: true,
    user_masked: rec.user_masked || '***',
    updated_at: rec.updated_at || null,
  };
}

function deleteCred(source, accountId) {
  const vault = readVault();
  const k = keyOf(source, accountId);
  if (!Object.prototype.hasOwnProperty.call(vault, k)) return false;
  delete vault[k];
  writeVault(vault);
  return true;
}

module.exports = {
  KEY_FILE,
  VAULT_FILE,
  maskUser,
  saveCred,
  getCred,
  hasCred,
  deleteCred,
};
