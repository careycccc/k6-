/**
 * Flutter App 专属登录/注册方式 —— 独立可执行的验证脚本。
 *
 * flutterAppLogin.js 本身是一套纯函数库(导出 flutterAutoLoginFlow/
 * flutterAutoLoginOrRegister/flutterPasswordLogin/sendFlutterAutoLoginVerifyCode)，
 * 没有自己的 k6 run 入口，之前在 scriptHub 里只能标 runnable:false。这个脚本
 * 补上一个最小化的真实验证入口，覆盖库里的核心路径：
 *
 *   1. flutterAutoLoginFlow：对一个全新生成的手机号走"发验证码 → 自动登录/注册
 *      二合一"完整流程(内部依次调用 sendFlutterAutoLoginVerifyCode 和
 *      flutterAutoLoginOrRegister，等于覆盖了库里最核心的两个函数)，断言返回
 *      isNewRegister===true(全新手机号应该走自动注册分支)、token/userId 都存在。
 *   2. flutterPasswordLogin：用一个明显不存在的手机号验证"负向路径"——账号不
 *      存在时应该返回 null 而不是抛异常/挂死。没有复用第1步新注册的账号做密码
 *      登录验证，是因为验证码自动登录不等同于设置了已知密码，要验证这条路径
 *      需要额外调后台改密码接口，范围会显著膨胀，这里先只验证函数本身的边界
 *      行为是否符合预期。
 *
 * 用法：k6 run flutterAppLoginVerify.js -e TENANT_ID=3004
 * 注意：目前 FLUTTER_PACKAGE_NAME_BY_TENANT 只实测配置过 3004 这一个租户
 *   （见 flutterAppLogin.js 注释），其它租户下 packageName 会退化成空字符串，
 *   函数调用本身仍然不会报错，但失去了"和 H5 版本区分"的验证意义。
 */

import { check } from 'k6';
import { AdminLogin } from './adminlogin.test.js';
import { flutterAutoLoginFlow, flutterPasswordLogin } from './flutterAppLogin.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';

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
    console.log('[FlutterVerify] 管理员登录...');
    const adminToken = AdminLogin(true);
    if (!adminToken) {
        throw new Error('[FlutterVerify] 管理员登录失败');
    }
    console.log('[FlutterVerify] ✅ 管理员登录成功');
    return { adminToken };
}

export default function (data) {
    // 全新手机号(913 开头 + 9 位随机数字，和项目里既有验证脚本同款生成方式)，
    // 保证每次跑都是一个没注册过的全新账号，isNewRegister 预期必然是 true。
    const newPhone = '913' + String(Math.floor(Math.random() * 900000000 + 100000000));
    console.log(`[FlutterVerify] 测试手机号: ${newPhone}`);

    // 场景一：验证码自动登录/注册二合一(核心路径)
    const loginResult = flutterAutoLoginFlow(newPhone, { token: data.adminToken }, { tenantId: TENANT_ID });
    check(loginResult, {
        'Flutter自动登录/注册-返回非空': (r) => r !== null,
        'Flutter自动登录/注册-isNewRegister为true(全新手机号)': (r) => r && r.isNewRegister === true,
        'Flutter自动登录/注册-返回token': (r) => r && !!r.token,
        'Flutter自动登录/注册-返回userId': (r) => r && !!r.userId,
    });

    // 场景二：密码登录的负向路径——账号不存在时应该返回 null，不抛异常/不挂死
    const notExistPhone = '913' + String(Math.floor(Math.random() * 900000000 + 100000000));
    const passwordLoginResult = flutterPasswordLogin(notExistPhone, 'qwer1234', { tenantId: TENANT_ID });
    check(passwordLoginResult, {
        'Flutter密码登录-账号不存在时返回null': (r) => r === null,
    });
}

export function teardown() {
    console.log('[FlutterVerify] 测试结束');
}
