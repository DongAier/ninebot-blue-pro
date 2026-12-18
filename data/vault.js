/**
 * Ninebot Blue Pro 本地原厂备份保险箱 (IndexedDB)
 * 用于离线持久化保存：
 * 1) 车辆参数快照 (BFG 0x10 / DIS 0x01 / TFT 0x23 只读寄存器)
 * 2) 原厂固件 .bin 本体（在线校验缓存或手动上传的原厂包，断网也可随时刷回）
 */

const DB_NAME = 'ninebot_blue_pro_vault';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_FIRMWARES = 'firmwares';

function openVaultDb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('当前浏览器不支持 IndexedDB 本地存储'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_FIRMWARES)) {
        db.createObjectStore(STORE_FIRMWARES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本地保险箱数据库失败'));
  });
}

async function runTx(storeName, mode, fn) {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    tx.oncomplete = () => {
      db.close();
      resolve(req?.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB 操作失败'));
    };
  });
}

export async function saveSnapshot(snapshot) {
  return runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.put(snapshot));
}

export async function listSnapshots() {
  const list = (await runTx(STORE_SNAPSHOTS, 'readonly', (s) => s.getAll())) || [];
  return list.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

export async function deleteSnapshot(id) {
  return runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.delete(id));
}

export async function saveFirmwareBackup(record) {
  return runTx(STORE_FIRMWARES, 'readwrite', (s) => s.put(record));
}

export async function listFirmwareBackups() {
  const list = (await runTx(STORE_FIRMWARES, 'readonly', (s) => s.getAll())) || [];
  return list.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

export async function getFirmwareBackup(id) {
  return runTx(STORE_FIRMWARES, 'readonly', (s) => s.get(id));
}

export async function deleteFirmwareBackup(id) {
  return runTx(STORE_FIRMWARES, 'readwrite', (s) => s.delete(id));
}
