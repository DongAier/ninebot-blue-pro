/**
 * Ninebot Blue Pro 主控制逻辑
 * 整合自 EVWD1337/NinebotDebug、yangslhappy/NinebotDebug-web、
 * sunce66666666/Ninebot-BFG-Calibration 与 DongAier/Ninebot-BFG (MIT License)
 */
import { NinebotBleClient } from './protocol/client.js';
import {
  BFG_CORE_BY_INDEX,
  bfgExpectedCore,
  bfgFormatCapacity,
  bfgNominalVoltage,
  bfgProfileForIndex,
  bfgVoltageCodeFor,
  bfgVoltageLabel
} from './protocol/bfg.js';
import {
  DIS_BOARD_ID,
  TFT_BOARD_ID,
  UUID_SERVICE_NINEBOT,
  UUID_SERVICE_NORDIC,
  calculateIapCrc
} from './protocol/constants.js';
import { md5, sha256 } from './protocol/crypto.js';
import { Encryption2 } from './protocol/encryption2.js';
import { hex, toHex } from './protocol/bytes.js';
import {
  DIS_RESCUABLE_MODELS,
  M95C_MK2_RESCUE_SPECS,
  NINEBOT_SN_PREFIXES,
  POWER_PANEL_V17_INFO,
  SAFE_TFT_STOCK,
  TFT_SAFE_FINGERPRINT,
  detectModelBySn,
  inspectBinaryHeader,
  loadOnlineFirmware,
  matchM95cRescueSpec
} from './data/catalog.js';
import {
  deleteFirmwareBackup,
  deleteSnapshot,
  getFirmwareBackup,
  listFirmwareBackups,
  listSnapshots,
  saveFirmwareBackup,
  saveSnapshot
} from './data/vault.js';

const $ = (id) => document.getElementById(id);

let currentIdentity = null;
let currentDetected = null;
let currentBfgState = null;

// 安全左 TFT 本地固件状态
let safeTftBytes = null;
let safeTftName = '';
let safeTftValid = false;

// 保险箱手动上传临时缓冲
let vaultManualFileBytes = null;
let vaultManualFileName = '';

// M95C+ MK2 专属救砖槽位已验真记录 ID
let m95cRescueIds = { tft: null, dis: null };

// 未知隔离区本地固件状态与两步确认锁
let unknownFwBytes = null;
let unknownFwName = '';
let unknownStep1Confirmed = false;

function appendLog(msg) {
  const logEl = $('logView');
  if (!logEl) return;
  const d = new Date();
  const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  logEl.textContent += `[${ts}] ${msg}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

function keyStorageName(serial) {
  return `ninebot_ble_key_${serial}`;
}

function formatHexSpaced(bytes) {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

function formatVersion(val) {
  if (val == null) return '—';
  return `${(val >> 8) & 0x0f}.${(val >> 4) & 0x0f}.${val & 0x0f} (0x${val.toString(16).toUpperCase()})`;
}

function parseHexByte(str, fallback = 0x3d) {
  const cleaned = String(str || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{1,2}$/.test(cleaned)) return fallback;
  return parseInt(cleaned, 16) & 0xff;
}

function setProgress(prefix, pct) {
  const wrap = $(`${prefix}ProgressWrap`);
  const fill = $(`${prefix}ProgressFill`);
  const txt = $(`${prefix}ProgressText`);
  if (wrap) wrap.style.display = 'flex';
  if (fill) fill.style.width = `${pct}%`;
  if (txt) txt.textContent = `${pct}%`;
}

const client = new NinebotBleClient({
  onLog: (m) => appendLog(m),
  onStatus: (s) => {
    $('txtStatus').textContent = s;
  },
  onIdentity: (identity) => {
    currentIdentity = identity;
    currentDetected = detectModelBySn(identity.serial);
    $('txtSerial').textContent = identity.serial;
    $('txtModelName').textContent = currentDetected ? currentDetected.displayName : '未知车型 (请用未知隔离区)';
    $('snWarningBanner').style.display = identity.serial.startsWith('N') ? 'block' : 'none';
    if ($('inVaultLabel') && !$('inVaultLabel').value.trim()) {
      $('inVaultLabel').value = identity.serial;
    }
    const saved = localStorage.getItem(keyStorageName(identity.serial));
    $('txtKeyStatus').textContent = saved
      ? `本机已存密钥 (${saved.slice(0, 6)}...)`
      : identity.savedKey
        ? '车辆已有配对记录（本机无密钥，请点临时配对）'
        : '尚未配对';

    if (currentDetected?.disModelId) {
      $('selDisModel').value = currentDetected.disModelId;
      populateDisAssets();
    }
    updateDisMatchBanner();
    refreshVaultUI();
    refreshButtons();
  },
  onAuthenticated: () => {
    appendLog('Encryption2 认证成功！');
    $('connBadge').textContent = '已认证';
    $('connBadge').className = 'badge badge-ok';
    refreshButtons();
  },
  onDisconnected: (reason) => {
    appendLog(`连接已断开：${reason}`);
    $('txtStatus').textContent = reason;
    $('connBadge').textContent = '未连接';
    $('connBadge').className = 'badge';
    currentIdentity = null;
    currentDetected = null;
    currentBfgState = null;
    updateDisMatchBanner();
    refreshVaultUI();
    refreshButtons();
  }
});

function isCurrentCarBlockedForDis() {
  if (!currentIdentity) return false;
  return !currentDetected?.disModelId;
}

function refreshButtons() {
  const connected = Boolean(client.server && client.server.connected);
  const authed = Boolean(client.authenticated);
  const busy = Boolean(client.otaInProgress);
  const serial = currentIdentity?.serial || '';
  const hasSavedKey = serial ? Boolean(localStorage.getItem(keyStorageName(serial))) : false;

  $('btnConnect').disabled = connected;
  $('btnDisconnect').disabled = !connected;
  $('btnPair').disabled = !connected || authed;
  $('btnLogin').disabled = !connected || authed || !hasSavedKey;

  document.querySelectorAll('.requires-auth').forEach((btn) => {
    btn.disabled = !authed || busy;
  });

  $('btnFlashSafeLocalTft').disabled = !authed || busy || !safeTftValid || !safeTftBytes;
  $('btnSaveManualToVault').disabled = !vaultManualFileBytes;

  const disBlocked = isCurrentCarBlockedForDis();
  $('btnFlashDis').disabled = !authed || busy || !$('chkDisRiskConfirm').checked || disBlocked;

  const unknownReady = authed && !busy && Boolean(unknownFwBytes) && $('chkUnknownAck').checked;
  $('btnUnknownStep1').disabled = !unknownReady;
  $('btnUnknownStep2').disabled = !unknownReady || !unknownStep1Confirmed;

  const btnM95cTft = $('btnRescueM95cTft');
  const btnM95cDis = $('btnRescueM95cDis');
  if (btnM95cTft) btnM95cTft.disabled = !authed || busy || !m95cRescueIds.tft;
  if (btnM95cDis) btnM95cDis.disabled = !authed || busy || !m95cRescueIds.dis;
}

function switchRightTab(tabId) {
  document.querySelectorAll('#rightTabNav .tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabId);
  });
  document.querySelectorAll('.col-right .tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === tabId);
  });
}

function initTabs() {
  document.querySelectorAll('#rightTabNav .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchRightTab(btn.dataset.tab);
    });
  });
  const btnJump = $('btnJumpVault');
  if (btnJump) {
    btnJump.addEventListener('click', () => {
      switchRightTab('panel-vault');
      const panel = $('panel-vault');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

/* ---------------- 连接与认证 ---------------- */
async function handleConnect() {
  try {
    const showAll = $('chkAllBle').checked;
    const reqOptions = showAll
      ? null
      : {
          filters: NINEBOT_SN_PREFIXES.map((prefix) => ({ namePrefix: prefix })),
          optionalServices: [UUID_SERVICE_NORDIC, UUID_SERVICE_NINEBOT]
        };
    $('connBadge').textContent = '连接中…';
    $('connBadge').className = 'badge badge-warn';
    const identity = await client.connect('', null, reqOptions);
    $('connBadge').textContent = '已连接(待认证)';
    $('connBadge').className = 'badge badge-warn';
    appendLog(`识别车辆：SN=${identity.serial} (${currentDetected ? currentDetected.displayName : '未知车型'})`);
    refreshButtons();
  } catch (err) {
    appendLog(`连接失败：${err.message}`);
    $('connBadge').textContent = '未连接';
    $('connBadge').className = 'badge badge-bad';
    refreshButtons();
  }
}

async function handlePair() {
  try {
    const secret16 = await client.pair();
    const hexKey = toHex(secret16);
    if (currentIdentity?.serial) {
      localStorage.setItem(keyStorageName(currentIdentity.serial), hexKey);
      $('txtKeyStatus').textContent = `本机已存密钥 (${hexKey.slice(0, 6)}...)`;
    }
    appendLog('临时配对成功，密钥已存入本机浏览器。');
  } catch (err) {
    appendLog(`临时配对失败：${err.message}`);
  } finally {
    refreshButtons();
  }
}

async function handleLogin() {
  try {
    const serial = currentIdentity?.serial;
    if (!serial) throw new Error('尚未获取到车辆 SN');
    const savedHex = localStorage.getItem(keyStorageName(serial));
    if (!savedHex) throw new Error('本机无该车密钥，请先执行「临时配对认证」');
    await client.login(hex(savedHex));
  } catch (err) {
    appendLog(`密钥认证失败：${err.message}`);
  } finally {
    refreshButtons();
  }
}

/* ---------------- Tab 1：BFG 计量模块 ---------------- */
function populateBfgIndexes() {
  const sel = $('selBfgIndex');
  const vCode = Number($('selBfgVoltage').value);
  const prevVal = sel.value || '5';
  sel.innerHTML = '';
  for (let idx = 0; idx <= 0x0f; idx++) {
    const mah = idx === 5 && vCode === 2 ? 24500 : BFG_CORE_BY_INDEX[idx];
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `0x${idx.toString(16).toUpperCase()} — ${(mah / 1000).toFixed(1)} Ah`;
    sel.appendChild(opt);
  }
  sel.value = prevVal;
}

function updateBfgUI(state) {
  currentBfgState = state;
  if (!state) return;
  const pHex = `0x${state.profile.toString(16).toUpperCase().padStart(2, '0')}`;
  const volt = bfgNominalVoltage(state.profile);
  const capMah = bfgExpectedCore(state.profile);
  $('bfgProfile').textContent = pHex;
  $('bfgVoltCap').textContent = `${volt > 0 ? `${volt}V` : '未知'} / ${bfgFormatCapacity(capMah)}`;
  $('bfgSocCap').textContent = `${state.soc}% / ${state.capacity} mAh`;
  $('bfgDisInfo').textContent = `0x${(state.voltageConfig ?? 0).toString(16).toUpperCase()} / ${formatVersion(state.meterVersion)}`;
  const vCode = bfgVoltageCodeFor(volt);
  if (vCode >= 0) {
    $('selBfgVoltage').value = String(vCode);
    populateBfgIndexes();
  }
  $('selBfgIndex').value = String((state.profile >> 4) & 0x0f);
}

async function handleReadBfg() {
  try {
    const st = await client.readBfgState();
    updateBfgUI(st);
    appendLog(`BFG 读取成功：profile=0x${st.profile.toString(16).toUpperCase().padStart(2, '0')}, SOC=${st.soc}%`);
  } catch (err) {
    appendLog(`读取 BFG 失败：${err.message}`);
  }
}

async function handleWriteBfg() {
  try {
    const serial = currentIdentity?.serial || '';
    if (serial.startsWith('N')) {
      if (!window.confirm(`安全拦截：${serial} 以 N 开头，确定仍要写入 BFG 计量模块吗？`)) return;
    }
    const vCode = Number($('selBfgVoltage').value);
    const idx = Number($('selBfgIndex').value);
    const target = bfgProfileForIndex(idx, vCode);
    const mah = bfgExpectedCore(target);
    if (!window.confirm(`确认写入 BFG：Profile 0x${target.toString(16).toUpperCase().padStart(2, '0')} (${bfgVoltageLabel(vCode)} / ${bfgFormatCapacity(mah)})？`)) {
      return;
    }
    appendLog(`正在写入 BFG 0x${target.toString(16).toUpperCase().padStart(2, '0')}，等待回读校验…`);
    await client.writeBfgProfile(target);
    appendLog('BFG 写入并回读校验一致！');
    await handleReadBfg();
  } catch (err) {
    appendLog(`BFG 写入失败：${err.message}`);
  }
}

/* ---------------- Tab 2：原厂备份与一键回滚保险箱 ---------------- */
function getOfficialBackupCandidates() {
  const list = [
    { id: 'tft_v341', boardId: '0x23', modelName: 'D/D3X 组合屏左 TFT', asset: SAFE_TFT_STOCK }
  ];
  for (const m of DIS_RESCUABLE_MODELS) {
    for (const a of m.assets) {
      if (a.isStock) {
        list.push({ id: `${m.id}_${a.file}`, boardId: '0x01', modelName: m.name, asset: a });
      }
    }
  }
  return list;
}

function populateVaultOfficialSelect() {
  const sel = $('selVaultOfficial');
  const candidates = getOfficialBackupCandidates();
  sel.innerHTML = '';
  candidates.forEach((c, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `[${c.boardId}] ${c.modelName} — ${c.asset.label}`;
    sel.appendChild(opt);
  });
}

async function handleExtractSnapshot() {
  try {
    const sn = currentIdentity?.serial || 'UNKNOWN';
    const bfg = await client.readBfgState();
    updateBfgUI(bfg);

    let disFwVer = null;
    try {
      const fw = await client.readDisRegister(0x1a, 2);
      disFwVer = (fw[0] & 0xff) | ((fw[1] & 0xff) << 8);
    } catch (_) {}

    const snap = {
      id: `snap_${sn}_${Date.now()}`,
      sn,
      modelName: currentDetected?.displayName || '未知车型',
      bfgProfile: bfg.profile,
      soc: bfg.soc,
      capacity: bfg.capacity,
      voltageConfig: bfg.voltageConfig,
      meterVersion: bfg.meterVersion,
      disFwVer,
      savedAt: new Date().toISOString()
    };
    await saveSnapshot(snap);
    appendLog(`已提取并保存车辆 ${sn} 的原厂参数快照！`);
    await refreshVaultUI();
  } catch (err) {
    appendLog(`提取参数快照失败：${err.message}`);
  }
}

async function handleSaveOfficialToVault() {
  const candidates = getOfficialBackupCandidates();
  const picked = candidates[Number($('selVaultOfficial').value)] || candidates[0];
  try {
    setProgress('vault', 0);
    const bytes = await loadOnlineFirmware(picked.asset, appendLog);
    const { fpSpaced, platform } = inspectBinaryHeader(bytes);
    const rec = {
      id: `fw_${picked.boardId}_${picked.asset.file}`,
      sn: currentIdentity?.serial || picked.modelName,
      boardId: picked.boardId,
      fileName: picked.asset.file,
      label: `${picked.modelName} · ${picked.asset.label}`,
      size: bytes.length,
      fpSpaced,
      platformName: platform?.name || picked.modelName,
      sha256: picked.asset.sha.toUpperCase(),
      source: '官方在线校验缓存',
      savedAt: new Date().toISOString(),
      bytes
    };
    await saveFirmwareBackup(rec);
    setProgress('vault', 100);
    appendLog(`已存入本机保险箱：${rec.fileName}`);
    await refreshVaultUI();
  } catch (err) {
    appendLog(`存入官方原厂包失败：${err.message}`);
  }
}

async function handleSaveManualToVault() {
  if (!vaultManualFileBytes) return;
  try {
    const boardId = $('selVaultBoard').value;
    const label = ($('inVaultLabel').value || '').trim() || currentIdentity?.serial || '自备原厂包';
    const hash = toHex(await sha256(vaultManualFileBytes)).toUpperCase();
    const { fpSpaced, platform } = inspectBinaryHeader(vaultManualFileBytes);
    const rec = {
      id: `fw_manual_${Date.now()}`,
      sn: currentIdentity?.serial || label,
      boardId,
      fileName: vaultManualFileName,
      label,
      size: vaultManualFileBytes.length,
      fpSpaced,
      platformName: platform?.name || '自定义/未知平台',
      sha256: hash,
      source: '本地手动上传',
      savedAt: new Date().toISOString(),
      bytes: vaultManualFileBytes
    };
    await saveFirmwareBackup(rec);
    appendLog(`已将自备原厂包「${vaultManualFileName}」存入保险箱 (绑定 ${label})。`);
    vaultManualFileBytes = null;
    vaultManualFileName = '';
    $('fileVaultManual').value = '';
    refreshButtons();
    await refreshVaultUI();
  } catch (err) {
    appendLog(`保存本地原厂包失败：${err.message}`);
  }
}

async function refreshVaultUI() {
  try {
    const [snaps, fws] = await Promise.all([listSnapshots(), listFirmwareBackups()]);
    const snapEl = $('snapshotList');
    const fwEl = $('firmwareVaultList');

    if (snapEl) {
      if (!snaps.length) {
        snapEl.innerHTML = '<div class="dim-text">暂无已保存的车辆参数快照。</div>';
      } else {
        snapEl.innerHTML = '';
        for (const s of snaps) {
          const volt = bfgNominalVoltage(s.bfgProfile);
          const cap = bfgFormatCapacity(bfgExpectedCore(s.bfgProfile));
          const item = document.createElement('div');
          item.className = 'vault-item';
          item.innerHTML = `
            <div class="vault-item-head">
              <span>${s.sn} (${s.modelName})</span>
              <span>Profile 0x${s.bfgProfile.toString(16).toUpperCase().padStart(2, '0')} · ${volt > 0 ? `${volt}V` : '?'} ${cap}</span>
            </div>
            <div class="vault-item-meta">DIS固件: ${formatVersion(s.disFwVer)} · 计量: ${formatVersion(s.meterVersion)} · 0x92: 0x${(s.voltageConfig ?? 0).toString(16).toUpperCase()} · 保存于 ${s.savedAt.slice(0, 19).replace('T', ' ')}</div>
            <div class="btn-row">
              <button type="button" class="btn btn-sm btn-safe btn-snap-restore requires-auth">恢复此 BFG 参数</button>
              <button type="button" class="btn btn-sm btn-snap-export">导出 JSON</button>
              <button type="button" class="btn btn-sm btn-ghost btn-snap-del">删除</button>
            </div>`;
          item.querySelector('.btn-snap-restore').addEventListener('click', async () => {
            if (!window.confirm(`确认将本车 BFG 恢复为快照 Profile 0x${s.bfgProfile.toString(16).toUpperCase().padStart(2, '0')}？`)) return;
            try {
              await client.writeBfgProfile(s.bfgProfile);
              appendLog(`已从快照恢复 BFG Profile 0x${s.bfgProfile.toString(16).toUpperCase().padStart(2, '0')}`);
              await handleReadBfg();
            } catch (err) {
              appendLog(`恢复 BFG 快照失败：${err.message}`);
            }
          });
          item.querySelector('.btn-snap-export').addEventListener('click', () => {
            const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `snapshot_${s.sn}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          });
          item.querySelector('.btn-snap-del').addEventListener('click', async () => {
            await deleteSnapshot(s.id);
            await refreshVaultUI();
          });
          snapEl.appendChild(item);
        }
      }
    }

    if (fwEl) {
      m95cRescueIds = { tft: null, dis: null };
      if (!fws.length) {
        fwEl.innerHTML = '<div class="dim-text">保险箱内暂无原厂固件文件，建议刷机前先在此存入对应原厂包。</div>';
      } else {
        fwEl.innerHTML = '';
        for (const fw of fws) {
          const rescueMatch = matchM95cRescueSpec(fw.sha256, fw.size, fw.fpHex);
          if (rescueMatch) {
            m95cRescueIds[rescueMatch.key] = fw.id;
          }
          const badgeHtml = rescueMatch
            ? '<span class="tag tag-safe" style="margin-left:6px;font-size:11px;">✅ M95C+ MK2 原厂亲生救砖包 · SHA-256 已验真</span>'
            : '';
          const item = document.createElement('div');
          item.className = 'vault-item';
          item.innerHTML = `
            <div class="vault-item-head">
              <span>[${fw.boardId}] ${fw.label || fw.fileName}${badgeHtml}</span>
              <span>${fw.size.toLocaleString()} B</span>
            </div>
            <div class="vault-item-meta">文件: ${fw.fileName} · 来源: ${fw.source}\n指纹: ${fw.fpSpaced} (${fw.platformName})\nSHA-256: ${fw.sha256}</div>
            <div class="btn-row">
              <button type="button" class="btn btn-sm btn-warn btn-fw-flash requires-auth">调取原厂备份刷回</button>
              <button type="button" class="btn btn-sm btn-fw-export">导出 .bin</button>
              <button type="button" class="btn btn-sm btn-ghost btn-fw-del">删除</button>
            </div>`;
          item.querySelector('.btn-fw-flash').addEventListener('click', async () => {
            const rec = await getFirmwareBackup(fw.id);
            if (!rec || !rec.bytes) return;
            const boardId = parseHexByte(rec.boardId, TFT_BOARD_ID);
            const ok = window.confirm(
              `【原厂回滚 · 单次确认】确认从保险箱调取「${rec.fileName}」刷回至板卡 ${rec.boardId}？\n刷写期间请勿断电！`
            );
            if (!ok) return;
            try {
              setProgress('vault', 0);
              await client.flash(boardId, rec.bytes, {
                onStage: (m) => appendLog(`[保险箱回滚 ${rec.boardId}] ${m}`),
                onProgress: (pct) => setProgress('vault', pct)
              });
              appendLog(`原厂备份「${rec.fileName}」刷回完成！`);
            } catch (err) {
              appendLog(`原厂备份刷回失败：${err.message}`);
            } finally {
              refreshButtons();
            }
          });
          item.querySelector('.btn-fw-export').addEventListener('click', async () => {
            const rec = await getFirmwareBackup(fw.id);
            if (!rec || !rec.bytes) return;
            const blob = new Blob([rec.bytes], { type: 'application/octet-stream' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = rec.fileName;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          });
          item.querySelector('.btn-fw-del').addEventListener('click', async () => {
            await deleteFirmwareBackup(fw.id);
            await refreshVaultUI();
          });
          fwEl.appendChild(item);
        }
      }
    }

    // 同步 M95C+ MK2 专属救砖槽位 UI
    const tftSlotEl = $('m95cTftSlotStatus');
    const disSlotEl = $('m95cDisSlotStatus');
    if (tftSlotEl) {
      if (m95cRescueIds.tft) {
        tftSlotEl.className = 'meta-box ok';
        tftSlotEl.textContent = `✅ 左屏 TFT (0x23) · ${M95C_MK2_RESCUE_SPECS.tft.file} 已验真入库，支持离线一键救砖`;
      } else {
        tftSlotEl.className = 'meta-box warn';
        tftSlotEl.textContent = `未入库：左屏 TFT (0x23) 请导入 ${M95C_MK2_RESCUE_SPECS.tft.file} (v342)`;
      }
    }
    if (disSlotEl) {
      if (m95cRescueIds.dis) {
        disSlotEl.className = 'meta-box ok';
        disSlotEl.textContent = `✅ 右屏 DIS (0x01) · ${M95C_MK2_RESCUE_SPECS.dis.file} 已验真入库，支持离线救砖`;
      } else {
        disSlotEl.className = 'meta-box warn';
        disSlotEl.textContent = `未入库：右屏 DIS (0x01) 请导入 ${M95C_MK2_RESCUE_SPECS.dis.file} (RAW M195CVCU)`;
      }
    }

    // 联动危险区与未知区的保险箱状态提醒
    const disCount = fws.filter((x) => x.boardId === '0x01').length;
    const tftCount = fws.filter((x) => x.boardId === '0x23').length;
    const disHint = $('disVaultHint');
    if (disHint) {
      const is2qdb = String(currentIdentity?.serial || '').toUpperCase().startsWith('2QDB');
      if (is2qdb && m95cRescueIds.dis) {
        disHint.className = 'meta-box ok';
        disHint.textContent = '✅ 已检测到 M95C+ MK2 (2QDB) 原厂右屏救砖包已验真入库，可前往「📦 备份保险箱」执行专属救砖。';
      } else if (disCount > 0) {
        disHint.className = 'meta-box ok';
        disHint.textContent = `✔ 本地保险箱已存有 ${disCount} 份 DIS (0x01) 原厂备份，支持离线一键刷回。`;
      } else {
        disHint.className = 'meta-box warn';
        disHint.textContent = '⚠ 保险箱内尚未存储任何 DIS (0x01) 原厂包！强烈建议先去「📦 备份保险箱」存入对应原厂包再刷写。';
      }
    }
    const unkHint = $('unknownVaultHint');
    if (unkHint) {
      unkHint.className = disCount + tftCount > 0 ? 'meta-box ok' : 'meta-box warn';
      unkHint.textContent =
        disCount + tftCount > 0
          ? `✔ 本地保险箱当前已有 ${tftCount} 份 TFT (0x23) 与 ${disCount} 份 DIS (0x01) 原厂备份。`
          : '⚠ 保险箱内暂无原厂固件备份！建议先在「📦 备份保险箱」提取快照并存入原厂安装包。';
    }
    refreshButtons();
  } catch (err) {
    appendLog(`读取保险箱状态失败：${err.message}`);
  }
}

/* ---------------- Tab 3：安全 · 左 TFT (0x23) ---------------- */
async function handleSelectSafeTft(file) {
  safeTftBytes = null;
  safeTftName = '';
  safeTftValid = false;
  const metaBox = $('safeTftMeta');
  if (!file) {
    metaBox.className = 'meta-box';
    metaBox.textContent = '尚未选择本地左 TFT 固件。';
    refreshButtons();
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = toHex(await sha256(bytes)).toUpperCase();
  const { fpHex, fpSpaced, platform } = inspectBinaryHeader(bytes);
  const isZ019 = fpHex === TFT_SAFE_FINGERPRINT && bytes.length >= 1600000 && bytes.length <= 2500000;

  if (!isZ019) {
    metaBox.className = 'meta-box bad';
    metaBox.textContent =
      `✘ 校验未通过（已拦截）：该文件不是 1.79MB 级 D3X 组合屏左 TFT 固件！\n` +
      `文件：${file.name} (${bytes.length.toLocaleString()} B)\n` +
      `前 8 字节指纹：${fpSpaced}\n` +
      `识别归属：${platform ? platform.name : '未知格式'}\n` +
      `如确需刷写未知/其他平台固件，请前往「🔴 未知·隔离区」。`;
  } else {
    safeTftBytes = bytes;
    safeTftName = file.name;
    safeTftValid = true;
    const isV17 = hash === POWER_PANEL_V17_INFO.sha;
    metaBox.className = 'meta-box ok';
    metaBox.textContent =
      `✔ 指纹校验通过：${isV17 ? POWER_PANEL_V17_INFO.label : 'D/D3X 组合屏 Z019 左 TFT 固件'}\n` +
      `文件：${file.name} (${bytes.length.toLocaleString()} B)\n` +
      `前 8 字节指纹：${fpSpaced}\n` +
      `SHA-256：${hash}`;
  }
  refreshButtons();
}

async function handleFlashSafeStockTft() {
  if (!window.confirm(`【单次确认】将在线下载并校验「${SAFE_TFT_STOCK.label}」刷入左侧 TFT (0x23)，是否继续？`)) {
    return;
  }
  try {
    setProgress('safeTft', 0);
    const bytes = await loadOnlineFirmware(SAFE_TFT_STOCK, appendLog);
    await client.flash(TFT_BOARD_ID, bytes, {
      onStage: (m) => appendLog(`[TFT 0x23] ${m}`),
      onProgress: (pct) => setProgress('safeTft', pct)
    });
    appendLog('原厂 TFT v341 恢复完成！');
  } catch (err) {
    appendLog(`原厂 TFT 刷写失败：${err.message}`);
  } finally {
    refreshButtons();
  }
}

async function handleFlashSafeLocalTft() {
  if (!safeTftValid || !safeTftBytes) return;
  if (!window.confirm(`【单次确认】确认将「${safeTftName}」刷入左侧 TFT (0x23)？\n不影响右侧 DIS 与整车骑行。`)) {
    return;
  }
  try {
    setProgress('safeTft', 0);
    await client.flash(TFT_BOARD_ID, safeTftBytes, {
      onStage: (m) => appendLog(`[TFT 0x23] ${m}`),
      onProgress: (pct) => setProgress('safeTft', pct)
    });
    appendLog('左侧 TFT 固件写入完成！');
  } catch (err) {
    appendLog(`左侧 TFT 刷写失败：${err.message}`);
  } finally {
    refreshButtons();
  }
}

/* ---------------- Tab 4：危险 · 右 DIS (0x01) ---------------- */
function populateDisModels() {
  const sel = $('selDisModel');
  sel.innerHTML = '';
  for (const m of DIS_RESCUABLE_MODELS) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = `${m.name} [${m.snHint}]`;
    sel.appendChild(opt);
  }
  populateDisAssets();
}

function populateDisAssets() {
  const model = DIS_RESCUABLE_MODELS.find((m) => m.id === $('selDisModel').value) || DIS_RESCUABLE_MODELS[0];
  const sel = $('selDisAsset');
  sel.innerHTML = '';
  model.assets.forEach((a, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = a.label;
    sel.appendChild(opt);
  });
  updateDisAssetMeta();
}

function updateDisAssetMeta() {
  const model = DIS_RESCUABLE_MODELS.find((m) => m.id === $('selDisModel').value) || DIS_RESCUABLE_MODELS[0];
  const asset = model.assets[Number($('selDisAsset').value)] || model.assets[0];
  $('disAssetMeta').textContent =
    `车型：${model.name}（${model.rescueNote}）\n文件名：${asset.file}\n大小：${asset.size.toLocaleString()} B | SHA-256：${asset.sha}`;
}

function updateDisMatchBanner() {
  const box = $('disMatchBanner');
  if (!currentIdentity) {
    box.className = 'meta-box';
    box.textContent = '尚未连接车辆：可预先浏览 5 款带原厂救砖包的车型固件；连车后将按 SN 前缀自动校验匹配度。';
    return;
  }
  if (currentDetected?.disModelId) {
    const m = DIS_RESCUABLE_MODELS.find((x) => x.id === currentDetected.disModelId);
    box.className = 'meta-box ok';
    box.textContent = `✔ 已连接车辆「${currentDetected.displayName}」匹配内置救砖方案「${m?.name || ''}」，可使用本区单次确认刷写或随时恢复原厂。`;
  } else {
    box.className = 'meta-box bad';
    box.textContent =
      `✘ 当前车辆（${currentDetected ? currentDetected.displayName : currentIdentity.serial}）无内置 DIS 原厂救砖包！\n` +
      `为防止变砖，已禁止在本区执行跨车型 DIS 写入；若仅刷左侧彩屏请前往「🟢 安全·左TFT」。`;
  }
}

async function handleFlashDis() {
  if (isCurrentCarBlockedForDis()) return;
  const model = DIS_RESCUABLE_MODELS.find((m) => m.id === $('selDisModel').value) || DIS_RESCUABLE_MODELS[0];
  const asset = model.assets[Number($('selDisAsset').value)] || model.assets[0];
  if (!window.confirm(`【危险操作 · 单次确认】确认向 DIS (0x01) 下载并刷入：\n${model.name} -> ${asset.label}？\n刷写期间切勿断电！`)) {
    return;
  }
  try {
    setProgress('dis', 0);
    const bytes = await loadOnlineFirmware(asset, appendLog);
    await client.flash(DIS_BOARD_ID, bytes, {
      onStage: (m) => appendLog(`[DIS 0x01] ${m}`),
      onProgress: (pct) => setProgress('dis', pct)
    });
    appendLog('DIS 固件写入完成！');
  } catch (err) {
    appendLog(`DIS 刷写失败：${err.message}`);
  } finally {
    refreshButtons();
  }
}

/* ---------------- Tab 5：未知 · 隔离自选刷写（强制二次确认） ---------------- */
async function handleSelectUnknownFw(file) {
  unknownFwBytes = null;
  unknownFwName = '';
  unknownStep1Confirmed = false;
  const box = $('unknownMetaBox');
  if (!file) {
    box.className = 'meta-box';
    box.textContent = '尚未选择本地未知固件文件。';
    refreshButtons();
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = toHex(await sha256(bytes)).toUpperCase();
  const crc = calculateIapCrc(bytes);
  const { fpSpaced, platform } = inspectBinaryHeader(bytes);
  unknownFwBytes = bytes;
  unknownFwName = file.name;
  box.className = 'meta-box';
  box.textContent =
    `文件名：${file.name}\n` +
    `大小：${bytes.length.toLocaleString()} B | IAP CRC32：0x${crc.toString(16).toUpperCase().padStart(8, '0')}\n` +
    `前 8 字节指纹：${fpSpaced}\n` +
    `指纹推算归属：${platform ? `${platform.name} (建议通道 ${platform.board})` : '未收录的未知平台'}\n` +
    `SHA-256：${hash}`;
  if (platform) $('selUnknownBoard').value = platform.board;
  refreshButtons();
}

function handleUnknownStep1() {
  if (!unknownFwBytes || !$('chkUnknownAck').checked) return;
  const board = $('selUnknownBoard').value;
  const ok = window.confirm(
    `【第 1 次确认】即将准备刷写未知固件：\n文件：${unknownFwName} (${unknownFwBytes.length.toLocaleString()} B)\n目标板卡：${board}\n\n确认信息无误并解锁第 2 次最终确认按钮吗？`
  );
  if (ok) {
    unknownStep1Confirmed = true;
    appendLog(`未知隔离区第 1 次确认通过（${unknownFwName} -> ${board}），等待第 2 次最终确认。`);
    refreshButtons();
  }
}

async function handleUnknownStep2() {
  if (!unknownStep1Confirmed || !unknownFwBytes) return;
  const boardId = parseHexByte($('selUnknownBoard').value, TFT_BOARD_ID);
  const boardLabel = boardId === TFT_BOARD_ID ? 'TFT (0x23)' : 'DIS (0x01)';
  const ok = window.confirm(
    `【第 2 次最终确认】警告：这将立即向 ${boardLabel} 写入未验证固件「${unknownFwName}」！\n刷写期间断电或固件不匹配可能导致变砖。\n\n最后一次确认：确定立即开始写入吗？`
  );
  if (!ok) return;

  try {
    setProgress('unknown', 0);
    await client.flash(boardId, unknownFwBytes, {
      onStage: (m) => appendLog(`[未知隔离区 ${boardLabel}] ${m}`),
      onProgress: (pct) => setProgress('unknown', pct)
    });
    appendLog('未知固件 IAP 刷写流程已完成。');
  } catch (err) {
    appendLog(`未知固件刷写异常中止：${err.message}`);
  } finally {
    unknownStep1Confirmed = false;
    refreshButtons();
  }
}

/* ---------------- Tab 6：灯光 / 寄存器 / 自检 ---------------- */
function rgbBytesFromHex(hex6) {
  const clean = hex6.replace(/^#/, '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const w = $('chkRgbByte4').checked ? 0xff : 0x00;
  return new Uint8Array([r, g, b, w]);
}

async function sendRgbColor(hex6) {
  try {
    const rgba = rgbBytesFromHex(hex6);
    const mode = $('chkRgbNoResp').checked ? 'no-response' : 'with-response';
    await client.setHandleRgbColors(rgba, rgba, { mode });
    appendLog(`已发送灯条颜色 #${hex6.replace(/^#/, '')} (第4字节=${rgba[3]}, ${mode})`);
  } catch (err) {
    appendLog(`灯条写入失败：${err.message}`);
  }
}

function decodeRegisterBytes(bytes) {
  const parts = [`HEX: ${formatHexSpaced(bytes)}`];
  if (bytes.length >= 2) {
    const u16 = bytes[0] | (bytes[1] << 8);
    parts.push(`u16_LE: ${u16} (0x${u16.toString(16).toUpperCase()})`);
  }
  if (bytes.length >= 4) {
    const u32 = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
    parts.push(`u32_LE: ${u32}`);
  }
  const ascii = Array.from(bytes, (b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
  parts.push(`ASCII: "${ascii}"`);
  return parts.join('  |  ');
}

async function handleReadRegister() {
  try {
    const mod = parseHexByte($('selRegModule').value, 0x01);
    const addr = parseHexByte($('inRegAddr').value, 0x3d);
    const len = Math.max(1, Math.min(32, Number($('inRegLen').value) || 2));
    const data = await client.readRegister(mod, addr, len);
    const line = `[0x${mod.toString(16).toUpperCase().padStart(2, '0')} : 0x${addr.toString(16).toUpperCase().padStart(2, '0')} (${len}B)] ${decodeRegisterBytes(data)}`;
    $('regResultBox').textContent = line;
    appendLog(`读取寄存器成功 ${line}`);
  } catch (err) {
    $('regResultBox').textContent = `读取失败：${err.message}`;
    appendLog(`读取寄存器失败：${err.message}`);
  }
}

async function handleProbeCommon() {
  const targets = [
    { name: '仪表 SN (DIS 0x10)', mod: 0x01, idx: 0x10, len: 14 },
    { name: '仪表固件版本 (DIS 0x1A)', mod: 0x01, idx: 0x1a, len: 2 },
    { name: '计量版本 (DIS 0x3D)', mod: 0x01, idx: 0x3d, len: 2 },
    { name: '仪表电压配置 (DIS 0x92)', mod: 0x01, idx: 0x92, len: 2 },
    { name: 'BFG Profile (BFG 0x00)', mod: 0x10, idx: 0x00, len: 1 },
    { name: 'BFG SOC (BFG 0x02)', mod: 0x10, idx: 0x02, len: 1 },
    { name: 'BFG 容量 (BFG 0x1C)', mod: 0x10, idx: 0x1c, len: 2 },
    { name: '左彩屏版本 (TFT 0x23:0x1A)', mod: 0x23, idx: 0x1a, len: 2 }
  ];
  const lines = ['=== 开始只读摸底探测 ==='];
  for (const t of targets) {
    if (!client.server || !client.server.connected || !client.authenticated) {
      lines.push('⚠ 连接已断开，跳过后续项。');
      $('regResultBox').textContent = lines.join('\n');
      break;
    }
    try {
      const data = await client.readRegister(t.mod, t.idx, t.len);
      lines.push(`✔ ${t.name}: ${decodeRegisterBytes(data)}`);
    } catch (err) {
      lines.push(`✘ ${t.name}: 跳过 (${err.message})`);
    }
    $('regResultBox').textContent = lines.join('\n');
  }
  appendLog('批量只读摸底完成。');
}

async function runSelfTest() {
  appendLog('=== 开始 Ninebot Blue Pro 离线自检 ===');
  try {
    const enc = await Encryption2.create('2QDBB2533J1283');
    const plainInit = hex('5AA5003E045B00');
    if (toHex(enc.decryptInitial(enc.encryptInitial(plainInit))) !== toHex(plainInit)) {
      throw new Error('Encryption2 Initial 往返异常');
    }
    appendLog('✔ Encryption2 Initial (0x5B) 往返校验通过');

    await enc.establish(hex('00112233445566778899AABBCCDDEEFF'), hex('102030405060708090A0B0C0D0E0F000'));
    const plainSes = hex('5AA5013E10010001');
    const dec = await enc.decryptFrame(await enc.encryptFrame(5, plainSes));
    if (!dec.valid || dec.counter !== 5 || toHex(dec.plain) !== toHex(plainSes)) {
      throw new Error('Encryption2 会话 AES-CTR/MAC 异常');
    }
    appendLog('✔ Encryption2 AES-128-CTR + CBC-MAC 会话校验通过');

    if (bfgExpectedCore(0x52) !== 24500 || bfgExpectedCore(0x50) !== 26000) {
      throw new Error('BFG 容量表校验异常');
    }
    appendLog('✔ BFG 容量表校验通过 (0x52=24.5Ah, 0x50=26.0Ah)');

    const snMatch = detectModelBySn('2QDBB2533J1283');
    const hdr = inspectBinaryHeader(hex('579241B2529D000D00112233'));
    if (!snMatch || snMatch.prefix !== '2QDB' || !hdr.platform?.safeTft) {
      throw new Error('SN 识别或指纹字典校验异常');
    }
    appendLog(`✔ SN 识别 (${snMatch.displayName}) 与指纹字典 (${hdr.platform.name}) 校验通过`);

    const crc = calculateIapCrc(new Uint8Array([1, 2, 3, 4]));
    if (crc !== 0xfffffff5 || md5(new Uint8Array([1])).length !== 16 || (await sha256(new Uint8Array([1]))).length !== 32) {
      throw new Error('CRC/MD5/SHA256 异常');
    }
    appendLog('✔ IAP CRC32 / MD5 / SHA-256 基础原语通过');

    // IndexedDB 保险箱读写往返自检
    await saveSnapshot({ id: '__selftest__', sn: 'TEST', modelName: 'SelfTest', bfgProfile: 0x50, savedAt: new Date().toISOString() });
    const allSnaps = await listSnapshots();
    const hit = allSnaps.find((x) => x.id === '__selftest__');
    await deleteSnapshot('__selftest__');
    if (!hit || hit.bfgProfile !== 0x50) {
      throw new Error('IndexedDB 保险箱读写校验失败');
    }
    appendLog('✔ IndexedDB 原厂备份保险箱读写与清理自检通过');
    appendLog('=== 全部自检 PASS ===');
  } catch (err) {
    appendLog(`✘ 自检失败：${err.message}`);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const envBadge = $('bleEnvBadge');
  if (navigator.bluetooth) {
    envBadge.textContent = 'Web Bluetooth 就绪';
    envBadge.className = 'badge badge-ok';
  } else {
    envBadge.textContent = '不支持 Web Bluetooth';
    envBadge.className = 'badge badge-bad';
  }

  initTabs();
  populateBfgIndexes();
  populateVaultOfficialSelect();
  populateDisModels();
  client.debugCaptureBle = $('chkCaptureRaw').checked;

  $('btnSelfTest').addEventListener('click', runSelfTest);
  $('btnConnect').addEventListener('click', handleConnect);
  $('btnPair').addEventListener('click', handlePair);
  $('btnLogin').addEventListener('click', handleLogin);
  $('btnDisconnect').addEventListener('click', () => client.disconnect('用户主动断开'));
  $('btnClearKey').addEventListener('click', () => {
    if (currentIdentity?.serial) {
      localStorage.removeItem(keyStorageName(currentIdentity.serial));
      $('txtKeyStatus').textContent = '本机密钥已清除';
      appendLog(`已清除 ${currentIdentity.serial} 本机密钥。`);
    } else {
      Object.keys(localStorage)
        .filter((k) => k.startsWith('ninebot_ble_key_'))
        .forEach((k) => localStorage.removeItem(k));
      appendLog('已清除本机全部九号密钥。');
    }
    refreshButtons();
  });

  // BFG
  $('selBfgVoltage').addEventListener('change', populateBfgIndexes);
  $('btnReadBfg').addEventListener('click', handleReadBfg);
  $('btnWriteBfg').addEventListener('click', handleWriteBfg);
  $('btnExportBfg').addEventListener('click', () => {
    const vCode = Number($('selBfgVoltage').value);
    const idx = Number($('selBfgIndex').value);
    const target = bfgProfileForIndex(idx, vCode);
    const payload = {
      tool: 'ninebot-blue-pro',
      serial: currentIdentity?.serial || 'UNKNOWN',
      profile: currentBfgState?.profile ?? target,
      voltageLabel: bfgVoltageLabel((currentBfgState?.profile ?? target) & 0x0f),
      capacityText: bfgFormatCapacity(bfgExpectedCore(currentBfgState?.profile ?? target)),
      savedAt: new Date().toISOString()
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bfg_backup_${payload.serial}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('fileImportBfg').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      if (typeof obj.profile !== 'number' || obj.profile < 0 || obj.profile > 255) throw new Error('无效备份');
      if ((obj.profile & 0x0f) <= 2) $('selBfgVoltage').value = String(obj.profile & 0x0f);
      populateBfgIndexes();
      $('selBfgIndex').value = String((obj.profile >> 4) & 0x0f);
      appendLog(`已导入 BFG 备份：Profile 0x${obj.profile.toString(16).toUpperCase().padStart(2, '0')}（尚未写入车辆）。`);
    } catch (err) {
      appendLog(`导入备份失败：${err.message}`);
    }
  });

  // 保险箱
  $('btnExtractSnapshot').addEventListener('click', handleExtractSnapshot);
  $('btnSaveOfficialToVault').addEventListener('click', handleSaveOfficialToVault);
  $('fileVaultManual').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) {
      vaultManualFileBytes = null;
      vaultManualFileName = '';
    } else {
      vaultManualFileBytes = new Uint8Array(await f.arrayBuffer());
      vaultManualFileName = f.name;
    }
    refreshButtons();
  });
  $('btnSaveManualToVault').addEventListener('click', handleSaveManualToVault);

  // M95C+ MK2 专属救砖中心
  const bindM95cImport = (inputId, spec) => {
    const el = $(inputId);
    if (!el) return;
    el.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const hash = toHex(await sha256(bytes)).toUpperCase();
        const { fpHex, fpSpaced, platform } = inspectBinaryHeader(bytes);
        if (hash !== spec.sha || bytes.length !== spec.size || fpHex !== spec.fpHex) {
          throw new Error(
            `校验未通过（已拒绝入库）：期望 ${spec.file} (${spec.size.toLocaleString()} B / 指纹 ${spec.fpHex} / SHA-256 ${spec.sha.slice(0, 12)}…)，实得 ${f.name} (${bytes.length.toLocaleString()} B / 指纹 ${fpHex} / SHA-256 ${hash.slice(0, 12)}…)`
          );
        }
        await saveFirmwareBackup({
          id: `m95c_rescue_${spec.key}`,
          boardId: spec.boardId,
          label: spec.label,
          fileName: spec.file,
          size: bytes.length,
          fpHex,
          fpSpaced,
          platformName: platform?.name || spec.label,
          sha256: hash,
          source: 'M95C+ MK2 专属救砖导入（强校验通过）',
          verifiedM95cRescue: true,
          savedAt: new Date().toISOString(),
          bytes
        });
        appendLog(`✅ 已验真并永久存入救砖包：${spec.label} (${spec.file})`);
        el.value = '';
        await refreshVaultUI();
      } catch (err) {
        appendLog(`❌ 导入救砖包失败：${err.message}`);
        el.value = '';
      }
    });
  };
  bindM95cImport('fileM95cTftRescue', M95C_MK2_RESCUE_SPECS.tft);
  bindM95cImport('fileM95cDisRescue', M95C_MK2_RESCUE_SPECS.dis);

  const runM95cRescueFlash = async (spec, needDoubleConfirm) => {
    const recId = m95cRescueIds[spec.key];
    if (!recId) return;
    const rec = await getFirmwareBackup(recId);
    if (!rec || !rec.bytes) {
      appendLog(`未在保险箱找到 ${spec.file}，请重新导入。`);
      return;
    }
    const boardId = parseHexByte(spec.boardId, TFT_BOARD_ID);
    if (needDoubleConfirm) {
      const step1 = window.confirm(
        `【高风险救砖 · 第 1/2 步确认】\n即将向右侧主控 DIS (${spec.boardId}) 刷回原厂亲生救砖包：\n${spec.label}\n(${spec.file}, ${rec.size.toLocaleString()} B)\n\n请确认车辆通电稳定，切勿中途断电或锁车！`
      );
      if (!step1) return;
      const step2 = window.confirm(
        `【高风险救砖 · 第 2/2 步最终确认】\n确定立刻开始写入右屏 DIS (${spec.boardId}) 吗？写入完成前不要退出页面！`
      );
      if (!step2) return;
    } else {
      const ok = window.confirm(
        `【单次确认】即将向左侧半彩屏 TFT (${spec.boardId}) 刷回原厂救砖包：\n${spec.label}\n(${spec.file}, ${rec.size.toLocaleString()} B)\n\n刷写期间请勿断电！`
      );
      if (!ok) return;
    }
    try {
      setProgress('vault', 0);
      await client.flash(boardId, rec.bytes, {
        onStage: (m) => appendLog(`[M95C+ MK2 救砖 ${spec.boardId}] ${m}`),
        onProgress: (pct) => setProgress('vault', pct)
      });
      appendLog(`✅ M95C+ MK2 专属救砖完成：${spec.label}`);
    } catch (err) {
      appendLog(`❌ M95C+ MK2 专属救砖失败：${err.message}`);
    } finally {
      refreshButtons();
    }
  };
  $('btnRescueM95cTft')?.addEventListener('click', () => runM95cRescueFlash(M95C_MK2_RESCUE_SPECS.tft, false));
  $('btnRescueM95cDis')?.addEventListener('click', () => runM95cRescueFlash(M95C_MK2_RESCUE_SPECS.dis, true));

  // 安全·左 TFT
  $('fileSafeTft').addEventListener('change', (e) => handleSelectSafeTft(e.target.files?.[0]));
  $('btnFlashSafeStockTft').addEventListener('click', handleFlashSafeStockTft);
  $('btnFlashSafeLocalTft').addEventListener('click', handleFlashSafeLocalTft);

  // 危险·右 DIS
  $('selDisModel').addEventListener('change', populateDisAssets);
  $('selDisAsset').addEventListener('change', updateDisAssetMeta);
  $('chkDisRiskConfirm').addEventListener('change', refreshButtons);
  $('btnFlashDis').addEventListener('click', handleFlashDis);

  // 未知·隔离区
  $('fileUnknownFw').addEventListener('change', (e) => handleSelectUnknownFw(e.target.files?.[0]));
  $('chkUnknownAck').addEventListener('change', () => {
    if (!$('chkUnknownAck').checked) unknownStep1Confirmed = false;
    refreshButtons();
  });
  $('selUnknownBoard').addEventListener('change', () => {
    unknownStep1Confirmed = false;
    refreshButtons();
  });
  $('btnUnknownStep1').addEventListener('click', handleUnknownStep1);
  $('btnUnknownStep2').addEventListener('click', handleUnknownStep2);

  // 工具与日志
  $('btnSendRgb').addEventListener('click', () => sendRgbColor($('inRgbPicker').value));
  document.querySelectorAll('.rgb-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('inRgbPicker').value = `#${btn.dataset.hex}`;
      sendRgbColor(btn.dataset.hex);
    });
  });
  $('btnReadReg').addEventListener('click', handleReadRegister);
  $('btnProbeCommon').addEventListener('click', handleProbeCommon);
  $('btnSendRaw').addEventListener('click', async () => {
    try {
      const raw = hex($('inRawFrame').value);
      if (raw.length < 7 || raw[0] !== 0x5a || raw[1] !== 0xa5) throw new Error('帧格式需以 5A A5 开头');
      await client.sendRawPlain(raw);
      appendLog(`已发送加密封装明文帧：${formatHexSpaced(raw)}`);
    } catch (err) {
      appendLog(`发帧失败：${err.message}`);
    }
  });
  $('chkCaptureRaw').addEventListener('change', () => {
    client.debugCaptureBle = $('chkCaptureRaw').checked;
  });
  $('btnClearLog').addEventListener('click', () => {
    $('logView').textContent = '';
  });
  $('btnExportLog').addEventListener('click', () => {
    const blob = new Blob([$('logView').textContent], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ninebot_blue_pro_log_${Date.now()}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  refreshVaultUI();
  refreshButtons();
  appendLog('Ninebot Blue Pro 初始化完成。可先切换到「📦 备份保险箱」提取或存入原厂备份，或直接连接车辆。');
});
