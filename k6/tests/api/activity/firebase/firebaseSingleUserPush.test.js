/**
 * firebaseSingleUserPush.test.js
 * Firebase 指定单个会员推送
 *
 * 和 firebaseBatchImport.test.js 同一条 API(/api/Firebase/AddUserMsg,
 * targetType=6=指定会员)，区别是那个脚本的目标名单来自同目录 1.txt(批量)，
 * 这个脚本直接用一个 USER_ID 参数(单个)，不需要先跑采集名单脚本。
 *
 * 运行方式（在 k6/tests/api/activity/firebase/ 目录下执行）：
 *   k6p -e TENANT=3004 -e USER_ID=123456 firebaseSingleUserPush.test.js
 *
 * 参数说明：
 *   TENANT   租户 ID（默认 3004）
 *   USER_ID  目标会员 userId（必填）
 *   REMARK   后台备注（可选，不传自动生成"指定推送自动化测试备注<时间戳>"）
 */

import { check } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../libs/http/tenantRequest.js';
import { createImageUploader } from '../../uploadFile/uploadFactory.js';
import { markTitle } from '../../../../libs/testDataMarker.js';

// ============================================================
// 参数
// ============================================================

const TENANT_ID = __ENV.TENANT || __ENV.TENANT_ID || '3004';
const USER_ID = (__ENV.USER_ID || '').trim();
const FIREBASE_ID = 300019; // 固定值，和 firebaseBatchImport.test.js 保持一致
const TAG = 'FirebaseSingleUserPush';

// ============================================================
// 模块顶层：预加载图片（k6 要求 open() 必须在顶层调用）
// ============================================================

// 路径相对于本文件（firebaseSingleUserPush.test.js），和 firebaseBatchImport.test.js 同目录同图片
const uploadFirebaseImage = createImageUploader(
    '../../uploadFile/img/firebase/1.png',
    TAG
);

// ============================================================
// K6 Options
// ============================================================

export const options = {
    scenarios: {
        firebase_single_push: {
            executor: 'per-vu-iterations',
            vus: 1,
            iterations: 1,
            maxDuration: '5m'
        }
    }
};

// ============================================================
// setup：登录 + 上传图片
// ============================================================

export function setup() {
    console.log(`[${TAG}] ========== Setup 开始 ==========`);
    console.log(`[${TAG}] 租户: ${TENANT_ID}`);
    console.log(`[${TAG}] 目标会员 userId: ${USER_ID}`);

    if (!USER_ID) {
        throw new Error(`[${TAG}] 必须传 -e USER_ID=<目标会员的userId>`);
    }

    // 后台登录——强制商户模式(第二参数true)，和 firebaseBatchImport.test.js
    // 同样的原因：图片上传(uploadFactory.js)硬编码走商户域名，集团token会
    // 域名/token 错配报错。
    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) {
        throw new Error(`[${TAG}] 后台登录失败，终止测试`);
    }
    console.log(`[${TAG}] ✅ 后台登录成功`);

    console.log(`[${TAG}] 上传 firebase 图片...`);
    const uploadResult = uploadFirebaseImage(adminToken);
    if (!uploadResult.success) {
        throw new Error(`[${TAG}] 图片上传失败: ${uploadResult.error}`);
    }

    // 从完整 URL 里提取相对路径，如：3004/other/xxx.webp
    const imageUrl = (uploadResult.src || '').replace(/^https?:\/\/[^/]+\//, '');
    console.log(`[${TAG}] ✅ 图片上传成功，imageUrl: ${imageUrl}`);

    console.log(`[${TAG}] ========== Setup 完成 ==========`);

    return { adminToken, imageUrl };
}

// ============================================================
// default：发送单个会员推送
// ============================================================

export default function (data) {
    const { adminToken, imageUrl } = data;

    const ts = Date.now();
    const title = markTitle(`指定推送${ts}`);
    const content = markTitle(`指定推送${ts}`);
    const remark = __ENV.REMARK || `指定推送自动化测试备注${ts}`;

    console.log(`[${TAG}] ===== 发送指定会员推送 =====`);
    console.log(`[${TAG}] title:    ${title}`);
    console.log(`[${TAG}] imageUrl: ${imageUrl}`);
    console.log(`[${TAG}] userId:   ${USER_ID}`);
    console.log(`[${TAG}] sendTime: ${ts}`);
    console.log(`[${TAG}] remark:   ${remark}`);

    const res = tenantRequest('/api/Firebase/AddUserMsg', {
        firebaseId: FIREBASE_ID,
        targetType: 6,
        title: title,
        content: content,
        imageUrl: imageUrl,
        clickType: 0,
        sendTimeType: 1,
        sendTime: ts,
        pushPriority: 1,
        survivalTime: 3600,
        targetDetail: USER_ID,
        remark: remark
    }, { token: adminToken, isDesk: false, forceTenant: true });

    const ok = !!(res && res.msgCode === 0);
    check(res, { [`[${TAG}] Firebase指定会员推送应能成功`]: () => ok });

    if (!ok) {
        console.error(`[${TAG}] ❌ AddUserMsg 失败: msgCode=${res ? res.msgCode : 'null'} msg=${res ? res.msg : ''}`);
        return;
    }

    console.log(`\n[${TAG}] ========== 🎉 指定推送成功 ==========`);
    console.log(`[${TAG}] 推送标题:  ${title}`);
    console.log(`[${TAG}] 目标会员:  ${USER_ID}`);
    console.log(`[${TAG}] ==========================================\n`);
}

// ============================================================
// handleSummary
// ============================================================

export function handleSummary(_data) {
    return {
        stdout: [
            '='.repeat(50),
            '  Firebase 指定会员推送 - 完成',
            '  请查阅上方日志确认推送结果',
            '='.repeat(50)
        ].join('\n') + '\n'
    };
}
