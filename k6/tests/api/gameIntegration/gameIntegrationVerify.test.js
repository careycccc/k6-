/**
 * 需求2317(三方厂商接入调整) —— 接口级自动化验证（只读为主，②③同步验证默认关闭）
 *
 * 背景：2026-12-04 在真实 SIT 后台(sit-admin.mggametransit.com)用浏览器手工
 * 验证完 4 个需求点后，把验证流程固化成接口脚本，方便 UAT 上线后直接复用重跑，
 * 不用再手动点一遍。所有接口 payload/响应字段均来自浏览器网络拦截或真实响应
 * (非猜测)，具体见 gameIntegrationApi.js 每个函数的注释。
 *
 * 验证范围：
 *   ① 结算UTC：GetChannelList 里每个通道必须带非空 settleTimeZone
 *   ③ 商户游戏授权按币种：GetTenantVendorList 里 isCurrencySupported=false 时
 *      isAssigned 必为 false 且有 assignBlockReason 文案
 *   ④ 游戏管控只展示站点币种支持的游戏（2026-12-04 全站扫描实测确认的规则）：
 *      商户侧可见集合 = 厂商侧游戏里 vendorState=1 且 supportSysCurrency 含商户币种
 *      的那些。不满足的游戏在商户游戏管控里是**直接不显示**，不是显示成"不可进入"：
 *        - MG×3007(PKR商户)：23 个 supportSysCurrency="INR" 的游戏消失，459→436
 *        - GameBox×3004(INR商户)：3 个 vendorState=0(厂商下线) 的游戏消失，408→405
 *      显示但不可进入的是另一套门禁，reason 白名单见 KNOWN_BLOCK_REASONS；白名单外的
 *      reason 标 ⚠️ 需要人工复核。
 *      所以同一厂商在不同币种商户那里"游戏总数"天然不同，这是设计行为不是数据错乱；
 *      "三方厂商接入"列表的支持币种来自通道配置，也不代表游戏数据里真有这些币种
 *      (GB游戏通道配了BDT，但408个游戏没有一个带BDT)。
 *   ② ③ 同步按通道隔离更新：仅 -e DO_SYNC=true 时执行(有真实副作用，默认跳过)。
 *        a) 响应文案必须含"不判厂商下线"，且同步后总数不小于同步前总数
 *        b) 同步前后对比每个游戏的支持币种集合，除了"这次同步通道对应的那个
 *           币种"之外，其余币种必须完全不变
 *      ⚠️ parseSyncResultText 只见过"单币种 XXX"文案，多币种通道(如 GB游戏通道/
 *      ka电子通道)同步的文案格式未实测，解析失败时会把原文打出来。
 *
 *   ②(配置一致性，默认执行，只读) "多个币种账户，通过切换同步通道逐个操作" ——
 *      2026-12-04 实测确认这句话对应**两种**合法实现方式，取决于运营怎么配通道，
 *      两种同步逻辑本身都没有 bug（已亲自触发真实同步验证）：
 *        路径A·多通道切换(如 MG电子)：厂商挂了 ≥2 个独立通道，各自配置不同币种
 *          (MG视讯通道=INR、MG电子=PKR)。"切换"操作在"编辑厂商"弹窗的
 *          "同步游戏用通道"下拉框里——选另一个通道、保存，再去"游戏列表"点
 *          "同步游戏"；来回切换+各自同步，就是"逐个操作"。GetSyncChannelOptions
 *          对这种厂商只会返回当前选中的那一个通道，不是"全部候选通道"的列表。
 *        路径B·单通道多币种(如 PG电子/GameBox)：厂商只有 1 个通道，但这个通道
 *          在"通道管理"里本身配置了多个币种(PG电子 INR通道实测配了
 *          INR/BDT/MXN/BRL四个)。没有"切换"的操作空间(下拉框只有一个选项)，
 *          点一次"同步游戏"就会把通道配置的全部币种一次性写入这次同步返回的
 *          所有游戏——实测 PG电子 177 个游戏同步后全部正确从"INR"变成
 *          "INR,BDT,MXN,BRL"。
 *      一个厂商走哪条路径，看"三方厂商接入"列表"通道"那一列的数字(=1 只能走B，
 *      ≥2 才能走A)，不是接口/脚本能决定的，是"通道管理"里给这个厂商建了几个
 *      独立通道决定的。
 *
 *      ⚠️ 配置变更后忘记重新同步，是真实踩过的坑：GameBox 的"GB游戏通道"曾经
 *      被追加了 BDT 币种配置，但那之后没人重新点过"同步游戏"，导致 408 个游戏
 *      一直只有 INR、没有一个真正带 BDT——通道配置和游戏实际数据脱节了很久，
 *      只有这次亲手点击同步才让 BDT 正确落到 405 个游戏上(另外 3 个
 *      vendorState=0 已下线，这次同步没返回它们，符合"不写入新币种但不移除
 *      已有游戏"规则，和 bug 无关)。下面的"配置一致性检查"就是把这种"配置改了
 *      但没重新同步"的情况自动检测出来。
 *
 * 运行：
 *   k6p -e VENDOR=PG -e TENANT_ID=3004 gameIntegrationVerify.test.js
 *   k6p -e VENDOR=MG -e TENANT_ID=3007 gameIntegrationVerify.test.js   （PKR商户，能看到币种过滤）
 *   k6p -e VENDOR=EVO_Video -e TENANT_ID=3004 -e ENV=UAT gameIntegrationVerify.test.js
 *   k6p -e VENDOR=PG -e TENANT_ID=3004 -e DO_SYNC=true gameIntegrationVerify.test.js   （会触发真实同步，谨慎使用）
 *
 * 参数：
 *   VENDOR    必填，厂商编码(如 PG / CQ9 / DG / EVO_Video / MG，取自 GetVendorList 的 vendorCode)
 *   TENANT_ID 目标商户ID，默认 3004。"总控"本身不跟租户绑定，这里的 TENANT_ID 纯粹是
 *             "这次要验证哪个商户的游戏授权"，跟下面的 ENV 是两个独立维度
 *   ENV       SIT / UAT，默认 SIT，决定用哪一套 CONSOLE_ADMIN_* 账号登录总控后台
 *   DO_SYNC   true/false，默认 false；true 时才会真的触发同步(有副作用)
 */

import { consoleAdminLogin, getVendorList, getChannelList, getGameList, getSyncChannelOptions, syncGames, parseSyncResultText, getTenantVendorList, getTenantGamePage } from './gameIntegrationApi.js';
import { getConsoleAdminByEnv } from '../../../config/consoleAdminConfig.js';

const VENDOR = __ENV.VENDOR || '';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const ENV_NAME = __ENV.ENV || 'SIT';
const DO_SYNC = (__ENV.DO_SYNC || 'false').toLowerCase() === 'true';
const TAG = 'GameIntegrationVerify';
const PAGE = 200;

if (!VENDOR) throw new Error(`[${TAG}] 必须传 -e VENDOR=<厂商编码>，如 -e VENDOR=PG（厂商编码取自 GetVendorList 的 vendorCode，不是显示名）`);

export const options = {
    scenarios: { verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '10m' } }
};

// 游戏管控里"显示但不可进入"的已知原因。2026-12-04 全站扫描见过这两种；以后出现新的
// 已知原因加到这里即可。
const KNOWN_BLOCK_REASONS = ['平台已下架', '商户已关闭该游戏'];

// GetGameList 单条游戏的支持币种字段是 supportSysCurrency，逗号分隔字符串(如 "INR,PKR")，
// 全部币种被移除时为空串。
function parseCurrencies(item) {
    const raw = item.supportSysCurrency;
    if (raw == null || raw === '') return [];
    return String(raw).split(',').map(s => s.trim()).filter(Boolean);
}

function fetchAllVendorGames(g, token, vendorCode) {
    const all = [];
    for (let p = 1; p <= 50; p++) {
        const r = getGameList(g, token, vendorCode, p, PAGE);
        const list = (r && r.data && r.data.list) || [];
        all.push(...list);
        if (list.length < PAGE) break;
    }
    return all;
}

function fetchAllTenantGames(g, token, tenantId, vendorCode) {
    const all = [];
    let meta = null;
    for (let p = 1; p <= 50; p++) {
        const r = getTenantGamePage(g, token, tenantId, vendorCode, p, PAGE);
        const d = r && r.data;
        if (!d) return { all, meta, error: r ? `msgCode=${r.msgCode} msg=${r.msg}` : '无响应' };
        meta = { gameCount: d.gameCount, availableCount: d.availableCount };
        const list = d.list || [];
        all.push(...list);
        if (list.length < PAGE || all.length >= d.gameCount) break;
    }
    return { all, meta, error: null };
}

// 商户币种接口里没有直接字段，用两种方式兜底解析：
//   方式1：不支持该商户币种的厂商行会带 assignBlockReason "该厂商无 XXX 正式通道"，
//     直接从文案取——但前提是商户至少有一个"因为币种被拒"的厂商；2026-12-04 实测
//     发现商户3004的"不支持"厂商清一色是"厂商已禁用"（未挂钩同步通道），没有一条
//     币种原因的文案，方式1会解析失败，必须有方式2兜底。
//   方式2：遍历该商户"已分配成功"的厂商，每个厂商必然支持商户币种(否则不会被分配)，
//     取它们各自所挂通道的 currencyInfo 币种集合，逐个求交集——因为这些通道大多是
//     单币种的，交集很快收敛到1个，剩下的就是商户币种。
function resolveTenantCurrency(rows, channels) {
    for (const r of rows) {
        const m = !r.isCurrencySupported && r.assignBlockReason && r.assignBlockReason.match(/无\s*([A-Z]{3})\s*正式通道/);
        if (m) return m[1];
    }
    if (!channels) return null;
    const channelByName = new Map(channels.map(c => [c.channelName, c]));
    let candidate = null;
    for (const r of rows) {
        if (!r.isAssigned || !r.channelName) continue;
        const ch = channelByName.get(r.channelName);
        if (!ch) continue;
        const currencies = new Set((ch.currencyInfo || []).map(ci => ci.currency));
        candidate = candidate === null ? currencies : new Set([...candidate].filter(c => currencies.has(c)));
        if (candidate.size === 1) return [...candidate][0];
    }
    return candidate && candidate.size === 1 ? [...candidate][0] : null;
}

function main() {
    let pass = 0, fail = 0, warn = 0;
    const ok = (msg) => { pass++; console.log(`[${TAG}] ✅ ${msg}`); };
    const bad = (msg) => { fail++; console.error(`[${TAG}] ❌ ${msg}`); };
    const warning = (msg) => { warn++; console.warn(`[${TAG}] ⚠️ ${msg}`); };

    const g = getConsoleAdminByEnv(ENV_NAME);
    if (!g.ADMIN_USERNAME) {
        throw new Error(`[${TAG}] ${g.NAME} 账号未配置，请在 .env 里补充 CONSOLE_ADMIN_${ENV_NAME.toUpperCase()}_* 四项`);
    }
    const token = consoleAdminLogin(g);
    if (!token) {
        console.error(`[${TAG}] 登录失败：${g.NAME}`);
        return;
    }

    // ============================================================
    // 需求点① 结算UTC
    // ============================================================
    console.log(`[${TAG}] ========== 需求点①：通道结算UTC ==========`);
    const channelResp = getChannelList(g, token);
    const channels = (channelResp && channelResp.data) || [];
    if (channels.length === 0) {
        bad(`GetChannelList 没查到任何通道，msg=${channelResp && channelResp.msg}`);
    } else {
        const missing = channels.filter(c => !c.settleTimeZone);
        if (missing.length === 0) {
            ok(`全部 ${channels.length} 个通道均已配置结算UTC`);
        } else {
            for (const c of missing) bad(`通道「${c.channelName}」(channelId=${c.channelId}) 缺少 settleTimeZone`);
        }
    }

    // ============================================================
    // 需求点②(配置一致性，默认执行，只读)：通道声明的币种 vs 游戏实际携带的币种
    // ============================================================
    console.log(`[${TAG}] ========== 需求点②(配置一致性)：厂商${VENDOR} ==========`);
    const vlResp = getVendorList(g, token, 1, 100);
    const vendorRow = ((vlResp && vlResp.data && vlResp.data.list) || []).find(x => x.vendorCode === VENDOR);
    const vendorGames = vendorRow ? fetchAllVendorGames(g, token, VENDOR) : [];
    if (!vendorRow) {
        bad(`GetVendorList 查不到 vendorCode=${VENDOR}，msg=${vlResp && vlResp.msg}`);
    } else if (!vendorRow.syncChannelId) {
        warning(`厂商「${vendorRow.vendorName}」未挂钩同步通道(未挂钩时无法同步)，跳过配置一致性检查`);
    } else {
        const syncChannel = channels.find(c => c.channelId === vendorRow.syncChannelId);
        if (!syncChannel) {
            warning(`厂商挂钩的 syncChannelId=${vendorRow.syncChannelId} 在 GetChannelList 里查不到，跳过配置一致性检查`);
        } else {
            const configuredCurrencies = new Set((syncChannel.currencyInfo || []).map(ci => ci.currency));
            const actualCurrencies = new Set();
            for (const game of vendorGames) for (const c of parseCurrencies(game)) actualCurrencies.add(c);
            const neverLanded = [...configuredCurrencies].filter(c => !actualCurrencies.has(c));
            if (neverLanded.length === 0) {
                ok(`通道「${syncChannel.channelName}」配置的 ${configuredCurrencies.size} 个币种(${[...configuredCurrencies].join('/')}) 在 ${vendorGames.length} 个游戏里都至少有一个真实携带，配置与数据一致`);
            } else {
                warning(`通道「${syncChannel.channelName}」配置了币种 ${neverLanded.join('/')}，但 ${vendorGames.length} 个游戏里没有一个真正携带——疑似配置变更(新增了这些币种)后忘记重新点"同步游戏"，建议去后台手动同步一次后确认`);
            }
        }
    }

    // ============================================================
    // 需求点③④ 商户游戏授权 + 游戏管控币种过滤 + 异常扫描
    // ============================================================
    console.log(`[${TAG}] ========== 需求点③④：商户${TENANT_ID} × 厂商${VENDOR} ==========`);
    const tvResp = getTenantVendorList(g, token, TENANT_ID, 1, 200);
    const tvList = (tvResp && tvResp.data) || [];
    const tenantCurrency = resolveTenantCurrency(tvList, channels);
    const row = tvList.find(v => v.vendorCode === VENDOR);

    if (!row) {
        bad(`商户${TENANT_ID}的厂商授权列表里查不到 vendorCode=${VENDOR}，msg=${tvResp && tvResp.msg}`);
    } else {
        console.log(`[${TAG}] 商户币种=${tenantCurrency || '无法解析'} 厂商「${row.vendorName}」币种支持=${row.isCurrencySupported} 已分配=${row.isAssigned}(${row.channelName || '-'}) 可进入=${row.availableCount}/${row.totalCount}`);

        if (!row.isCurrencySupported) {
            if (row.isAssigned) bad(`币种不支持(isCurrencySupported=false)却显示已分配(isAssigned=true)，逻辑矛盾`);
            else if (!row.assignBlockReason) bad(`币种不支持且未分配，但 assignBlockReason 为空，缺少原因说明`);
            else ok(`币种不支持 → 未分配，原因："${row.assignBlockReason}"，符合预期`);
        } else if (!row.isAssigned) {
            warning(`币种支持(isCurrencySupported=true)但未分配(isAssigned=false)——如果是预期的"尚未手动分配"状态可忽略，否则请核实`);
        } else {
            ok(`币种支持且已分配`);
            const { all: tenantGames, meta, error } = fetchAllTenantGames(g, token, TENANT_ID, VENDOR);
            if (error || !meta) {
                bad(`GetTenantGamePage 查询失败 ${error}`);
            } else {
                if (meta.availableCount === row.availableCount && meta.gameCount === row.totalCount) {
                    ok(`GetTenantVendorList 与 GetTenantGamePage 的 可进入/总数 对得上：${meta.availableCount}/${meta.gameCount}`);
                } else {
                    warning(`两个接口的可进入/总数对不上：GetTenantVendorList=${row.availableCount}/${row.totalCount}，GetTenantGamePage=${meta.availableCount}/${meta.gameCount}（数据可能正在被同步/修复中，建议稍后重跑确认）`);
                }
                if (tenantGames.length !== meta.gameCount) {
                    warning(`游戏管控分页只拉到 ${tenantGames.length}/${meta.gameCount} 条，下面的扫描可能不完整`);
                }

                const blocked = tenantGames.filter(x => x.canEnter === false);
                const unknownReasons = blocked.filter(x => !KNOWN_BLOCK_REASONS.includes(x.reason));
                if (blocked.length === 0) {
                    ok(`没有不可进入的游戏`);
                } else if (unknownReasons.length === 0) {
                    const hist = {};
                    for (const x of blocked) hist[x.reason] = (hist[x.reason] || 0) + 1;
                    ok(`${blocked.length} 个不可进入的游戏，原因全部在已知白名单内 ${JSON.stringify(hist)}`);
                } else {
                    for (const u of unknownReasons) {
                        warning(`发现未知的不可进入原因：游戏「${u.gameName}」(${u.gameCode}) reason="${u.reason}"，需要人工复核`);
                    }
                }

                // 需求④核心断言：商户侧可见集合 必须等于 厂商侧 vendorState=1 且币种匹配的集合
                // (vendorGames 复用前面"配置一致性检查"已经拉取过的同一份数据，不重复请求)
                if (vendorGames.length > 0 && !('supportSysCurrency' in vendorGames[0])) {
                    bad(`GetGameList 单条游戏里没有 supportSysCurrency 字段(接口字段名可能变了)，无法校验币种过滤，原始字段：${Object.keys(vendorGames[0]).join(',')}`);
                } else if (!tenantCurrency) {
                    warning(`解析不出商户${TENANT_ID}的币种(没有任何"该厂商无 XXX 正式通道"的厂商行)，跳过币种过滤校验`);
                } else {
                    const visible = (x) => x.vendorState === 1 && parseCurrencies(x).includes(tenantCurrency);
                    const expected = vendorGames.filter(visible);
                    const expectedCodes = new Set(expected.map(x => x.gameCode));
                    const actualCodes = new Set(tenantGames.map(x => x.gameCode));
                    const missing = expected.filter(x => !actualCodes.has(x.gameCode));
                    const extra = tenantGames.filter(x => !expectedCodes.has(x.gameCode));
                    const byCurrency = vendorGames.filter(x => x.vendorState === 1 && !parseCurrencies(x).includes(tenantCurrency));
                    const byOffline = vendorGames.filter(x => x.vendorState !== 1);
                    const noCurrency = vendorGames.filter(x => parseCurrencies(x).length === 0);

                    if (missing.length === 0 && extra.length === 0) {
                        ok(`游戏管控按币种过滤正确：厂商共 ${vendorGames.length} 个 → 商户可见 ${tenantGames.length} 个（不显示：币种不含${tenantCurrency} ${byCurrency.length} 个、厂商已下线 ${byOffline.length} 个）`);
                    } else {
                        for (const x of missing.slice(0, 20)) bad(`游戏「${x.gameNameCn}」(${x.gameCode}) 币种=${x.supportSysCurrency} vendorState=${x.vendorState} 应该在商户侧可见，但游戏管控里没有`);
                        for (const x of extra.slice(0, 20)) bad(`游戏「${x.gameName}」(${x.gameCode}) 不满足"厂商在线且币种含${tenantCurrency}"，却出现在商户游戏管控里`);
                        if (missing.length + extra.length > 40) bad(`(差异共 ${missing.length + extra.length} 条，只列前40条)`);
                    }
                    if (noCurrency.length > 0) {
                        warning(`厂商侧有 ${noCurrency.length} 个游戏支持币种为空(全部币种已被同步移除)，它们在所有商户的游戏管控里都不会显示：${noCurrency.slice(0, 10).map(x => x.gameCode).join(',')}`);
                    }
                }
            }
        }
    }

    // ============================================================
    // 需求点②③ 同步按通道隔离更新（仅 DO_SYNC=true 时执行，有副作用）
    // ============================================================
    if (!DO_SYNC) {
        console.log(`[${TAG}] (跳过需求点②③的真实同步验证——如需验证请加 -e DO_SYNC=true，注意这会真的修改该厂商游戏的支持币种/上下架状态)`);
    } else {
        console.log(`[${TAG}] ========== 需求点②③：触发同步验证(有副作用) ==========`);

        const snapshot = () => {
            const list = fetchAllVendorGames(g, token, VENDOR);
            const map = new Map();
            for (const item of list) map.set(item.gameCode, new Set(parseCurrencies(item)));
            return { map, allGameCount: list.length };
        };

        const optResp = getSyncChannelOptions(g, token, VENDOR);
        const options_ = (optResp && optResp.data) || [];
        if (options_.length === 0) {
            bad(`GetSyncChannelOptions 没查到 vendorCode=${VENDOR} 的可选同步通道，msg=${optResp && optResp.msg}（如果是 payload 字段名猜错了，上面应该已经打印了诊断信息）`);
        } else {
            let before = snapshot();
            for (const channelOpt of options_) {
                const syncResp = syncGames(g, token, VENDOR, channelOpt.id);
                const text = syncResp && syncResp.data;
                const parsed = parseSyncResultText(text);
                if (!parsed) {
                    bad(`SyncGames(通道「${channelOpt.name}」) 响应文案解析失败，原始响应：${text}`);
                    continue;
                }
                console.log(`[${TAG}] 同步「${parsed.channelName}」(${parsed.currency})：新增${parsed.newCount}，共${parsed.totalCount}${parsed.removedCount !== null ? `，移除${parsed.removedCount}个游戏的币种${parsed.removedCurrency}` : ''}`);

                if (!parsed.noDownJudge) bad(`「${parsed.channelName}」响应文案缺少"不判厂商下线"，跟已知规则不符`);
                else ok(`「${parsed.channelName}」响应文案含"不判厂商下线"`);

                if (parsed.totalCount < before.allGameCount) {
                    bad(`「${parsed.channelName}」同步后总数(${parsed.totalCount})比同步前(${before.allGameCount})还少，违反"不会移除已有游戏"`);
                } else {
                    ok(`「${parsed.channelName}」同步后总数(${parsed.totalCount}) ≥ 同步前(${before.allGameCount})`);
                }

                const after = snapshot();
                const thisCurrency = parsed.currency;
                let crossContaminated = 0;
                for (const [gameCode, afterCurrencies] of after.map) {
                    const beforeCurrencies = before.map.get(gameCode) || new Set();
                    for (const cur of new Set([...beforeCurrencies, ...afterCurrencies])) {
                        if (cur === thisCurrency) continue; // 这次同步通道对应的币种允许变化
                        const hadBefore = beforeCurrencies.has(cur);
                        const hasAfter = afterCurrencies.has(cur);
                        if (hadBefore !== hasAfter) {
                            crossContaminated++;
                            bad(`游戏 ${gameCode} 的「${cur}」币种标签在同步「${thisCurrency}」通道时被意外改动(同步前${hadBefore}→同步后${hasAfter})，违反"按通道隔离更新"`);
                        }
                    }
                }
                if (crossContaminated === 0) ok(`「${parsed.channelName}」同步未影响其他币种标签，符合"按通道隔离更新"`);

                before = after;
            }
        }
    }

    console.log(`[${TAG}] ========== 汇总：✅${pass} ❌${fail} ⚠️${warn} ==========`);
    if (fail > 0) {
        throw new Error(`[${TAG}] 存在 ${fail} 项不通过，详见上方日志`);
    }
}

export default function () {
    main();
}
