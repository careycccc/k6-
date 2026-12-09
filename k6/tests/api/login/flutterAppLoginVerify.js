/**
 * Flutter App 专属登录/注册方式 —— 独立可执行的验证脚本。
 *
 * flutterAppLogin.js 本身是一套纯函数库，没有自己的 k6 run 入口，之前在
 * scriptHub 里只能标 runnable:false。这个脚本补上一个真实验证入口。
 *
 * ⚠️ 2026-12-09 用户澄清：Flutter App 只有一种登录/注册方式——验证码方式
 * （对应 /api/Home/MobileAutoLogin，flutterAutoLoginFlow/flutterAutoLoginOrRegister，
 *   isOnlyLogin=false：传了账号就用这个账号走验证码登录，没传账号就随机生成一个
 *   全新手机号走验证码自动注册，二合一、不是分开的两个入口）。flutterAppLogin.js
 *   里还有个 flutterPasswordLogin（对应 H5 风格的 /api/Home/Login 密码登录），
 *   虽然 2026-11-10 抓包时也记录了这个接口，但不是 Flutter App 真实会用到的登录
 *   方式——这个验证脚本按用户澄清只测验证码这一种方式，不测密码登录（之前版本
 *   验证脚本测过密码登录的负向路径，已删除，不是本次要覆盖的场景）。
 *
 * 用法：
 *   k6 run flutterAppLoginVerify.js -e TENANT_ID=3004
 *   # 指定已存在账号，走"验证码登录"分支(预期 isNewRegister=false)：
 *   k6 run flutterAppLoginVerify.js -e TENANT_ID=3004 -e PHONE_NUMBER=912026xxxxxx
 *   # 不传 PHONE_NUMBER：随机生成一个全新手机号，走"验证码自动注册"分支
 *   (预期 isNewRegister=true)
 */

import { check } from 'k6';
import { AdminLogin } from './adminlogin.test.js';
import { flutterAutoLoginFlow } from './flutterAppLogin.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const PHONE_NUMBER = __ENV.PHONE_NUMBER || '';

export const options = {
    scenarios: {
        flutter_login_verify: {
            executor: 'per-vu-iterations',
            vus: 1,
            iterations: 1,
            maxDuration: '2m',
        },
    },
};

export function setup() {
    console.log(`[FlutterVerify] 管理员登录(租户 ${TENANT_ID}，强制商户自己登录)...`);
    // forceTenant=true + 显式传 TENANT_ID：拿到的是"商户自己登录"的 token，不是
    // 集团 token。后面 flutterAutoLoginFlow 里传给 sendToGetVerCode 的 forceTenant
    // 必须同样是 true，两处要保持一致——否则"商户 token 被当成集团 token 去查询"
    // 会报 "Account type does not match the admin site"，或者更隐蔽地查到一个
    // 跟发验证码时完全不同的域名/范围下，表现为"查不到验证码"（这正是用户上一次
    // 实跑踩到的坑：AdminLogin 没传 tenantId 导致 resolveTenant 走了 fallback 链，
    // 叠加 forceTenant 标记没有透传给 sendToGetVerCode，两个问题一起导致验证码
    // 查询域名和发送域名对不上）。
    const adminToken = AdminLogin(true, TENANT_ID);
    if (!adminToken) {
        throw new Error('[FlutterVerify] 管理员登录失败');
    }
    console.log('[FlutterVerify] ✅ 管理员登录成功');
    return { adminToken };
}

export default function (data) {
    const usingProvidedAccount = !!PHONE_NUMBER;
    // 传了账号就用这个账号(预期走登录分支)，没传就随机生成一个全新手机号
    // (预期走自动注册分支)——和 flutterAutoLoginOrRegister 本身"二合一"的
    // 设计完全对应，不是我们这边额外加的逻辑分支。
    const phone = usingProvidedAccount
        ? PHONE_NUMBER
        : ('913' + String(Math.floor(Math.random() * 900000000 + 100000000)));
    console.log(`[FlutterVerify] ${usingProvidedAccount ? '使用指定账号走验证码登录' : '随机生成新账号走验证码自动注册'}: ${phone}`);

    const loginResult = flutterAutoLoginFlow(
        phone,
        { token: data.adminToken, forceTenant: true },
        { tenantId: TENANT_ID }
    );

    const expectedIsNewRegister = !usingProvidedAccount;
    check(loginResult, {
        'Flutter验证码登录/注册-返回非空': (r) => r !== null,
        'Flutter验证码登录/注册-返回token': (r) => r && !!r.token,
        'Flutter验证码登录/注册-返回userId': (r) => r && !!r.userId,
        [`Flutter验证码登录/注册-isNewRegister符合预期(${expectedIsNewRegister})`]: (r) => r && r.isNewRegister === expectedIsNewRegister,
    });
}

export function teardown() {
    console.log('[FlutterVerify] 测试结束');
}
