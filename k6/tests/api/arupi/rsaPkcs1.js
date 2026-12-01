/**
 * 纯 JS 实现的 RSA 公钥加密（PKCS#1 v1.5 padding），对应 Java 侧
 * `Cipher.getInstance("RSA/ECB/PKCS1Padding")` 的加密方向。
 *
 * 为什么要自己实现：k6 原生 `k6/crypto` 只有哈希/HMAC，没有 RSA；WebCrypto 标准的
 * `RSA-OAEP`/`RSASSA-PKCS1-v1_5`（签名用）都不是这里需要的"RSAES-PKCS1-v1_5 加密"，
 * 项目里也没有引入任何第三方 RSA 库（jsencrypt/node-forge 等）。这里用 k6 原生支持的
 * BigInt 手写 DER 解析 + modPow + PKCS1 填充，已在本机 k6 v1.7.1 下跑通验证
 * （不依赖 TextEncoder，用 charCodeAt 手动转 ASCII 字节，k6 没有全局 TextEncoder）。
 */

/* global BigInt */
// 同理：BigInt 是k6(sobek引擎)支持的ES2020全局，项目 .eslintrc.js 的 parserOptions.ecmaVersion
// 还没提到能识别它，这里单独声明，不改公共 eslint 配置。

/** 大端字节数组 -> BigInt */
function bytesToBigInt(bytes) {
  let r = 0n;
  for (let i = 0; i < bytes.length; i++) r = (r << 8n) | BigInt(bytes[i]);
  return r;
}

/** BigInt -> 固定长度（len 字节）的大端字节数组 */
function bigIntToBytes(n, len) {
  const out = new Uint8Array(len);
  let x = n;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

/** 快速模幂：base^exp mod m */
function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

/**
 * 从 X.509 SubjectPublicKeyInfo（DER，即 PEM 去掉头尾、换行后的那段 Base64）里
 * 解析出 RSAPublicKey 的 modulus(n) 和 exponent(e)。
 * 结构固定：SEQUENCE { AlgorithmIdentifier, BIT STRING { SEQUENCE { INTEGER n, INTEGER e } } }
 */
function parseRsaPublicKeyFromSpki(derBytes) {
  let pos = 0;

  function readLength() {
    let len = derBytes[pos++];
    if (len & 0x80) {
      const numBytes = len & 0x7f;
      len = 0;
      for (let i = 0; i < numBytes; i++) len = (len << 8) | derBytes[pos++];
    }
    return len;
  }

  function readTLV() {
    const tag = derBytes[pos++];
    const len = readLength();
    const start = pos;
    pos += len;
    return { tag, start, len };
  }

  const outer = readTLV(); // SEQUENCE SubjectPublicKeyInfo
  if (outer.tag !== 0x30) throw new Error('RSA公钥DER格式异常：外层不是SEQUENCE');
  pos = outer.start;

  const algId = readTLV(); // SEQUENCE AlgorithmIdentifier，跳过不解析
  pos = algId.start + algId.len;

  const bitString = readTLV(); // BIT STRING
  if (bitString.tag !== 0x03) throw new Error('RSA公钥DER格式异常：缺少BIT STRING');
  pos = bitString.start + 1; // BIT STRING 内容首字节是"未使用位数"，RSA key固定为0x00

  const rsaPubKeySeq = readTLV(); // SEQUENCE RSAPublicKey { n, e }
  if (rsaPubKeySeq.tag !== 0x30) throw new Error('RSA公钥DER格式异常：缺少RSAPublicKey SEQUENCE');
  pos = rsaPubKeySeq.start;

  const nTlv = readTLV(); // INTEGER n
  const eTlv = readTLV(); // INTEGER e

  const nBytes = derBytes.slice(nTlv.start, nTlv.start + nTlv.len);
  const eBytes = derBytes.slice(eTlv.start, eTlv.start + eTlv.len);

  // DER INTEGER 为保证最高位不被误读为负数，可能带一个前导 0x00，n 的真实字节长度要去掉它
  const nByteLen = nBytes[0] === 0x00 ? nBytes.length - 1 : nBytes.length;

  return { n: bytesToBigInt(nBytes), e: bytesToBigInt(eBytes), nByteLen };
}

/** ASCII 字符串 -> 字节数组（密码/nonce 场景只含ASCII，不需要 TextEncoder） */
function asciiToBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

/**
 * RSA 公钥加密（PKCS#1 v1.5 padding）。
 * @param {string} plaintext 明文（ASCII）
 * @param {Uint8Array} publicKeyDerBytes SubjectPublicKeyInfo 的 DER 字节
 * @returns {Uint8Array} 密文字节，长度等于 modulus 字节长度
 */
export function rsaEncryptPkcs1(plaintext, publicKeyDerBytes) {
  const { n, e, nByteLen } = parseRsaPublicKeyFromSpki(publicKeyDerBytes);
  const msgBytes = asciiToBytes(plaintext);
  const k = nByteLen;

  // PKCS#1 v1.5: 00 || 02 || PS(非零随机字节，至少8字节) || 00 || M
  if (msgBytes.length > k - 11) {
    throw new Error(`明文过长，无法用该RSA公钥做PKCS1填充：明文${msgBytes.length}字节，最大允许${k - 11}字节`);
  }
  const psLen = k - msgBytes.length - 3;
  const eb = new Uint8Array(k);
  eb[0] = 0x00;
  eb[1] = 0x02;
  for (let i = 0; i < psLen; i++) {
    let b = 0;
    while (b === 0) b = Math.floor(Math.random() * 256);
    eb[2 + i] = b;
  }
  eb[2 + psLen] = 0x00;
  eb.set(msgBytes, 3 + psLen);

  const m = bytesToBigInt(eb);
  const c = modPow(m, e, n);
  return bigIntToBytes(c, k);
}
