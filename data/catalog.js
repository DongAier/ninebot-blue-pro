/**
 * 固件资产清单、SN 车型前缀映射、12 平台前 8 字节指纹识别与在线镜像加载校验
 * 整合自 yangslhappy/NinebotDebug-web (MIT)、EVWD1337/NinebotDebug (MIT) 与实车分析数据
 */
import { sha256 } from '../protocol/crypto.js';
import { toHex } from '../protocol/bytes.js';

/** 上游 MIT 仓库固定 commit，保证官方资产 SHA-256 长期一致 */
export const UPSTREAM_COMMIT = '1f6d60703d94b2a949019ea2cb14d70b1408a957';

export const MIRRORS = [
  (file) => `https://cdn.jsdelivr.net/gh/EVWD1337/NinebotDebug@${UPSTREAM_COMMIT}/app/src/main/assets/${file}`,
  (file) => `https://raw.githubusercontent.com/EVWD1337/NinebotDebug/${UPSTREAM_COMMIT}/app/src/main/assets/${file}`
];

/** 20 组九号车辆 SN 前缀识别表（含实测 2QDB M95C+ MK2） */
export const PREFIX_TABLE = [
  { prefix: '2QDB', disModelId: null, tftSafe: true, displayName: 'M95C+ MK2 (D3X 组合屏)' },
  { prefix: '0WDA', disModelId: 'dis', tftSafe: true, displayName: 'MzMIX 2024' },
  { prefix: '2PDE', disModelId: 'mzmix25', tftSafe: true, displayName: 'MzMIX 2025' },
  { prefix: '2PDA', disModelId: null, tftSafe: true, displayName: 'MzMAX 2025 / MMAX2 110P' },
  { prefix: '2PDD', disModelId: null, tftSafe: true, displayName: 'Mz110' },
  { prefix: '2VDA', disModelId: null, tftSafe: true, displayName: 'MMAX110 Mk2' },
  { prefix: '1RDA', disModelId: 'mmax2', tftSafe: false, displayName: 'MMAX2 110P' },
  { prefix: '1RDF', disModelId: 'mmax2', tftSafe: false, displayName: 'MMAX2 110P EVA' },
  { prefix: 'N4DE', disModelId: null, tftSafe: false, displayName: 'Dz110P' },
  { prefix: 'N4DI', disModelId: null, tftSafe: false, displayName: 'Dz110P Mk2' },
  { prefix: '1PDB', disModelId: null, tftSafe: false, displayName: 'Kz110' },
  { prefix: '0KDK', disModelId: 'f2z', tftSafe: true, displayName: 'F2z 110 MAX' },
  { prefix: '0MDA', disModelId: null, tftSafe: false, displayName: 'Cz90' },
  { prefix: '26DA', disModelId: null, tftSafe: true, displayName: 'Fz1 60' },
  { prefix: '36DB', disModelId: null, tftSafe: true, displayName: 'Fz3 110' },
  { prefix: '36DC', disModelId: null, tftSafe: true, displayName: 'Fz3 30' },
  { prefix: '3QDB', disModelId: null, tftSafe: true, displayName: 'Fz5 110' },
  { prefix: '4LDA', disModelId: 'mz3', tftSafe: false, displayName: 'Mz3 30' },
  { prefix: '4LDB', disModelId: 'mz3', tftSafe: false, displayName: 'Mz3 30 闪骑' },
  { prefix: '2HDC', disModelId: null, tftSafe: true, displayName: 'N3 70c' }
];

export const NINEBOT_SN_PREFIXES = PREFIX_TABLE.map((r) => r.prefix);

export function detectModelBySn(serial) {
  if (!serial) return null;
  const sn = String(serial).toUpperCase();
  return PREFIX_TABLE.find((row) => sn.startsWith(row.prefix)) ?? null;
}

/** 组合屏左侧 2.4 寸 TFT 安全指纹与实测功率面板 SHA-256 */
export const TFT_SAFE_FINGERPRINT = '579241B2529D000D';
export const POWER_PANEL_V17_INFO = {
  file: 'TFT_Z019CYX25E8C8297_v341_power_panel_v17_blueEncrypt.bin',
  size: 1796400,
  sha: '5D0D1864988425474C3E712601915F7E7B07E0C43CDFCE8267C58A31862A8310',
  label: 'Z019 左侧 TFT 电压/电流/功率面板 v17'
};

/** 15 大硬件平台前 8 字节指纹字典（用于本地 .bin 导入防误刷识别） */
export const PLATFORM_FINGERPRINTS = {
  '579241B2529D000D': { board: '0x23', name: 'D/D3X 组合屏左 TFT (Z019/F2Z 1.79MB)', safeTft: true },
  'A2B579C7F23FDBAF': { board: '0x23', name: '全彩智驾大屏 TFT (MZ3/E80MK2 4MB 级)', safeTft: false },
  'D7ABF04C4D326E0B': { board: '0x01', name: 'M95C+ MK2 (2QDB) 原厂 DIS (RAW M195CVCU)', safeTft: false },
  'F39A66C080C71D66': { board: '0x01', name: 'MZ MIX 2024 / WMDLB v601 / F2Z 救砖 DIS', safeTft: false },
  '0119B587C9D6826A': { board: '0x01', name: 'MZ MIX 25 / MZMAX 2025 DIS', safeTft: false },
  '597839F9D2BCC7AC': { board: '0x01', name: 'MMAX2 110P / MMAX110 MK2 DIS', safeTft: false },
  '361BB5B83DD90D06': { board: '0x01', name: 'FZ330 / FZ3 110 DIS', safeTft: false },
  '071C5BA1E8692AE6': { board: '0x01', name: 'MZ3 30 DIS', safeTft: false },
  'DD5D308A445049F5': { board: '0x01', name: 'CZ90 DIS', safeTft: false },
  '7DA302E4930366D9': { board: '0x01', name: 'F2Z v865 DIS', safeTft: false },
  '4A56A8D698BE9103': { board: '0x01', name: 'F2Z 110 MAX 2401 DIS', safeTft: false },
  'E360F557EBDF9CF2': { board: '0x01', name: 'F90M DIS (~100KB)', safeTft: false },
  '91A9AA2F21E23BB6': { board: '0x01', name: 'NZMIX DIS (~100KB)', safeTft: false },
  '03AF1FB082C38131': { board: '0x01', name: 'VZ MIX V3.2.7 DIS (~100KB)', safeTft: false },
  '0478CD3AEAEAFFAC': { board: '0x01', name: 'MZ1 30 V2.0.4 DIS (RAW F43VCU)', safeTft: false }
};

/** M95C+ MK2 (2QDB) 专属原厂亲生救砖包校验规范（纯哈希/指纹元数据，不含二进制文件） */
export const M95C_MK2_RESCUE_SPECS = {
  tft: {
    key: 'tft',
    boardId: '0x23',
    file: '0156_0156.bin',
    size: 1791552,
    fpHex: '579241B2529D000D',
    sha: '65973F1858607D63F0A0F2E98580FCB1F835E1AFC5280C5BCFCAE788775ACFC1',
    label: 'M95C+ MK2 左屏原厂 TFT v342 (0156)'
  },
  dis: {
    key: 'dis',
    boardId: '0x01',
    file: '0B0C_0B0C.bin',
    size: 423024,
    fpHex: 'D7ABF04C4D326E0B',
    sha: '0390042258DE28CECEE9AD745A913CEF436EB66C62EB7E7AFAD3F58F2830780B',
    label: 'M95C+ MK2 右屏原厂 DIS (0B0C / RAW M195CVCU)'
  }
};

/** 校验某份固件是否精确匹配 M95C+ MK2 (2QDB) 原厂救砖包 */
export function matchM95cRescueSpec(shaHex, size, fpHex) {
  const normSha = String(shaHex || '').toUpperCase();
  const normFp = String(fpHex || '').toUpperCase();
  for (const spec of Object.values(M95C_MK2_RESCUE_SPECS)) {
    if (normSha === spec.sha && Number(size) === spec.size && (!normFp || normFp === spec.fpHex)) {
      return spec;
    }
  }
  return null;
}

export function inspectBinaryHeader(bytes) {
  if (!bytes || bytes.length < 8) {
    return { fpHex: '', fpSpaced: '不足 8 字节', platform: null };
  }
  const fpHex = toHex(bytes.subarray(0, 8)).toUpperCase();
  const fpSpaced = Array.from(bytes.subarray(0, 8), (b) =>
    b.toString(16).toUpperCase().padStart(2, '0')
  ).join(' ');
  const platform = PLATFORM_FINGERPRINTS[fpHex] || null;
  return { fpHex, fpSpaced, platform };
}

/** 安全操作区：组合屏左 TFT 原厂恢复包（MIT 上游在线可校验拉取） */
export const SAFE_TFT_STOCK = {
  file: 'TFT_Z019CYX25E8C8297_v341_blueEncrypt.bin',
  sha: '6610f143cc2c11b0ede7815db923e775f0751aea42653995b7eb063c02583bfa',
  size: 1791280,
  label: 'D/D3X 组合屏左侧 TFT 原厂 v341（恢复包）'
};

/**
 * 危险操作区（DIS 0x01）：仅收录同时具备「原厂恢复/救砖包」的 5 款已验证车型
 */
export const DIS_RESCUABLE_MODELS = [
  {
    id: 'dis',
    name: 'MZ MIX 2024 (WMDLB25FKA0960)',
    snHint: '0WDA',
    rescueNote: '含原厂 v601 恢复包',
    assets: [
      {
        file: 'DIS_WMDLB25FKA0960_v601_blueEncrypt.bin',
        sha: '7b1fe3e991e46bd17ae0f5bfd817efcaa00b94a4c895b58752c1e3742321e6f5',
        size: 385024,
        label: '【原厂恢复】DIS 原厂 v601',
        isStock: true
      },
      {
        file: 'DIS_WMDLB25FKA0960_v601_speed.bin',
        sha: '896707acff852ba2c8902ad6c9b424690130e72b3b2f5094ea0f0b3939b99973',
        size: 385024,
        label: 'DIS 仅解速 v601',
        isStock: false
      },
      {
        file: 'DIS_WMDLB25FKA0960_v601_display_full_v4_time_voltage_v1_blueEncrypt.bin',
        sha: 'aa3f4c55aab061a9b5f76fc685369572c4e5a19d352325501c93997c66763260',
        size: 385024,
        label: 'DIS 显示解锁 + 时间电压 V1',
        isStock: false
      },
      {
        file: 'DIS_WMDLB25FKA0960_v601_display_full_v4_time_voltage_v2_index33_blueEncrypt.bin',
        sha: 'eefcb3c7a4a13f295e041a79b0ff09ac0cc434e37a0f8db7102446c5ae1c74dc',
        size: 385024,
        label: 'DIS 显示解锁 + 时间电压 V2',
        isStock: false
      },
      {
        file: 'DIS_WMDLB25FKA0960_v601_time_voltage_v1_blueEncrypt.bin',
        sha: '406b2d3bc67ca73159d2308975d3db827d80671427859fbf133c3147034d803a',
        size: 385024,
        label: 'DIS 原厂 + 时间电压 V1',
        isStock: false
      },
      {
        file: 'DIS_WMDLB25FKA0960_v601_time_voltage_v2_index33_blueEncrypt.bin',
        sha: '9374be930b5c176270a3c2e0001a9fbfe8b1ac5095c890a1db170822beaf23e5',
        size: 385024,
        label: 'DIS 原厂 + 时间电压 V2',
        isStock: false
      }
    ]
  },
  {
    id: 'mz3',
    name: 'MZ3 30 (v2.37.8412)',
    snHint: '4LDA / 4LDB',
    rescueNote: '含原厂 v2.37.8412 恢复包',
    assets: [
      {
        file: 'MZ3_30_original.bin',
        sha: '05ce8df3d7e987291254e627da1e5dcac31f27fdbb03bb125ce5d23c099cd1ac',
        size: 418104,
        label: '【原厂恢复】MZ3 30 原厂',
        isStock: true
      },
      {
        file: 'MZ3_30_speed.bin',
        sha: '120cae28f60ea52fcf0f595800867916f84127822aebfc741eb09438649a6d24',
        size: 418104,
        label: 'MZ3 30 解速',
        isStock: false
      }
    ]
  },
  {
    id: 'mmax2',
    name: 'Mmax2 110P (v6.4.1)',
    snHint: '1RDA / 1RDF',
    rescueNote: '含原厂 v6.4.1 恢复包',
    assets: [
      {
        file: 'MMAX2_110P_stock.bin',
        sha: '412b037f2ddc043316cfb90625535be7cca685c630ff4b65d0d29f38c536d28c',
        size: 431312,
        label: '【原厂恢复】Mmax2 110P 原厂',
        isStock: true
      },
      {
        file: 'MMAX2_110P_speed.bin',
        sha: '0e463517e5e06d547525681e459807b21bc81496dd5c38d7d322e5e330a82641',
        size: 431312,
        label: 'Mmax2 110P 解速（第三方）',
        isStock: false
      }
    ]
  },
  {
    id: 'mzmix25',
    name: 'MZ MIX 25 (v3.1.5)',
    snHint: '2PDE',
    rescueNote: '含原厂 v3.1.5 恢复包',
    assets: [
      {
        file: 'MZMIX25_stock.bin',
        sha: '10c06f9fb2fafeeefa9d6b5b5f2a23a571afa5b0392d961de9343c7299b835fe',
        size: 412736,
        label: '【原厂恢复】MZ MIX 25 原厂',
        isStock: true
      },
      {
        file: 'MZMIX25_speed.bin',
        sha: 'c0023c8fbddc0ad9cc258203511becc8228633adf437f8a322c0b1369bc519bc',
        size: 412736,
        label: 'MZ MIX 25 解速（第三方）',
        isStock: false
      }
    ]
  },
  {
    id: 'f2z',
    name: 'F2z 110 MAX (v865)',
    snHint: '0KDK',
    rescueNote: '含原厂 v865 与专用救砖包',
    assets: [
      {
        file: 'F2Z_DIS_v865_stock.bin',
        sha: '67550fb0783ce6d202b0437d656d4a0c5049b34d567785166303061c66bea9d4',
        size: 412840,
        label: '【原厂恢复】F2z 110 MAX v865 原厂',
        isStock: true
      },
      {
        file: 'F2Z_DIS_v865_rescue.bin',
        sha: '3737f0a709b95820035c4f44ec458784eaab8545e5068dded0aa653a5baf72c9',
        size: 412840,
        label: '【救砖专用】F2z 110 MAX v865 救砖包',
        isStock: true
      },
      {
        file: 'F2Z_DIS_v865_25.bin',
        sha: '8ada27246f41818f41cc9333c0eff4798119b578fa7abb0e6c61165f21861672',
        size: 412840,
        label: 'F2z 110 MAX v865 显示解锁',
        isStock: false
      }
    ]
  }
];

const downloadCache = new Map();

/**
 * 从上游 MIT 镜像下载并执行精确大小 + SHA-256 校验（移植自 NinebotDebug-web/src/services/firmware.ts）
 */
export async function loadOnlineFirmware(asset, logFn = () => {}) {
  if (downloadCache.has(asset.file)) {
    return downloadCache.get(asset.file);
  }
  const errors = [];
  for (const makeUrl of MIRRORS) {
    const url = makeUrl(asset.file);
    const host = url.split('/')[2] || 'mirror';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      logFn(`正在从 ${host} 下载 ${asset.file}…`);
      const res = await fetch(url, { mode: 'cors', cache: 'default', signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length !== asset.size) {
        throw new Error(`字节大小不匹配（${bytes.length} != ${asset.size}）`);
      }
      const hash = toHex(await sha256(bytes)).toLowerCase();
      if (hash !== asset.sha.toLowerCase()) {
        throw new Error(`SHA-256 校验不一致（${hash.slice(0, 16)}…）`);
      }
      downloadCache.set(asset.file, bytes);
      logFn(`下载并校验通过：${asset.file} (${bytes.length} B)`);
      return bytes;
    } catch (err) {
      errors.push(`${host}: ${err.message}`);
      logFn(`镜像失败 ${host}：${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`在线固件拉取失败：\n${errors.join('\n')}`);
}
