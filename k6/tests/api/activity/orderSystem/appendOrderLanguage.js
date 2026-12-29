/**
 * 给已存在的工单类型批量追加/补全一种显示语言的翻译内容（"更新"专用脚本）
 *
 * 职责边界：本脚本只负责"更新已存在的工单类型记录"，调用 /api/TenantForm/Update；
 * 不负责"新建全新工单类型"，那是 createOrder.js / createOrdersystem.js 的职责
 * （调用 /api/TenantForm/Create）。两个接口语义完全不同，绝不能混用——
 * 见下方"接口踩坑"。
 *
 * 背景（2026-12-29，3008 商户实测确认）：
 * 新开一个"单语言商户"站点（如 3008 只支持印尼语）时，后台的工单类型骨架
 * 本身大多已经存在（产品/运营预置的历史模板），translationData 数组里甚至
 * 已经"占了"目标语言这个坑位（language === 'id' 的记录是存在的），但那条
 * 记录的 formTitles.text 和每个 fields[].name.text 全部是空字符串 ""
 * ——不是"缺这个语言"，而是"这个语言的内容是空壳"。
 * 无论是哪种情况，只要后端按"当前选定显示语言"去 translationData 里找到的
 * 那条记录标题/字段名是空的，都会拒绝，报错：
 *   "The form title and field names must be provided in the currently
 *    selected display language."
 *
 * 实测还发现：同一个工单类型（workOrderTypeId 相同）在后台可能存在多条
 * 记录（已登录版本/未登录版本/历史重复数据），不能假设"一个类型只有一条
 * 记录"，所以本脚本直接遍历后台已存在、已启用的全部记录逐条处理，而不是
 * 按 oderyconfig.js 的 25+ 条配置去反查某一条。
 *
 * 接口踩坑（2026-12-29，浏览器 Network 面板实测确认）：真正的"更新已存在
 * 工单类型"接口是 /api/TenantForm/Update，不是 /api/TenantForm/Create！
 * 此前误以为"Create 接口 + 带 id 字段 = 更新模式"，实际上 Create 接口无论
 * payload 是否带 id 都会新建一条全新记录，绝不会更新已有记录。这个误用
 * 批量跑了两轮，一共产生了 46 条脏数据（workOrderTypeId 相同、内容残缺、
 * lastUpdatedBy 都是脚本登录账号）。这些脏记录的共同特征是：
 *   - formTitles.text 有内容（标题翻译是对的，因为按 TRANSLATIONS 字典
 *     查到的文本本身没问题）
 *   - fields 永远是空数组 []（Create 接口新建记录时，payload 里 fields[]
 *     复用的是"借来的"字段 id——属于另一条记录——接口无法识别这些 id 归属
 *     于这条全新记录，于是整个 fields 更新被静默丢弃）
 *   - isLoginForm 被固定写成了 0（无论原本该是 0 还是 1）
 * 处理方式不是删除/禁用这些脏数据，而是直接对它们调用 Update 接口把正确
 * 内容"转正"写进去（用户 2026-12-29 明确指示）：
 *   - fields 为空数组时，不能遍历它（永远不会发生任何事），要改用
 *     oderyconfig.js 里对应 config.fields 重新构造：field.id:0 代表
 *     "在这条记录下新建一个字段"，name.id:0 代表"新建这个字段的翻译文本"
 *     ——已通过浏览器实测验证这个写法对已存在记录真实生效。
 *   - isLoginForm 不能信任这条记录自己的值，要用匹配到的候选 config 的
 *     isLoginForm 覆盖纠正。
 *   - 同一 workOrderTypeId 有「已登录/未登录」两条候选、且两者字段集合不同
 *     时（如"一对一客服"），由于 isLoginForm 已被污染不可信，优先用这条
 *     记录自己"标题文本"反查哪个候选的翻译与之逐字相同来精确匹配，而不是
 *     用已被污染的 isLoginForm 做匹配。
 *
 * 本脚本的完整处理流程：
 *   1. GetPageList 查出当前商户下全部"启用"状态的记录
 *   2. 查详情：
 *      - 若 translationData 里完全没有目标语言这个坑位 → 跳过，不提交
 *        （2026-12-29 3004 多语言站点实测确认：这不是"缺一个语言去新建"
 *        那么简单，/api/TenantForm/Update 这个接口本身不支持"给一条已
 *        存在记录开通一个从未存在过的语言坑位"——试过借用 en 的 field.id
 *        拼 payload、试过把 field.id 全改成 0（参照 Create 接口新建语义）、
 *        试过把这条记录现有的全部语言连同新增的一起提交，三种写法分别报
 *        11057/11057/181 三种不同的后端拒绝，结论是这条路走不通，只能
 *        如实报告跳过，详见下方处理分支里的完整记录）。
 *      - 若已经有目标语言但标题/字段文本为空 → 直接用这条记录自己的
 *        fields 结构（原样保留每个 field 的真实 id/type），只把空的
 *        name.text 和空的 formTitles.text 填上翻译内容；非空的字段/标题
 *        视为已经人工填好，不覆盖。
 *      - 若已经有目标语言但 fields 是空数组（脏数据特征）→ 见上方踩坑，
 *        改用 config.fields 全部以 id:0 新建。
 *   3. 用上一步构造好的 fields + formTitles + 纠正后的 isLoginForm，带上
 *      工单的 id，调用 /api/TenantForm/Update 提交这一条 translationData
 *
 * 匹配翻译内容的方式：
 *   - 标题：按后台返回的 workOrderTypeName（中文名）去 createOrdersystem.js
 *     的 TRANSLATIONS 字典取对应语言译文。
 *   - 字段名：按后台返回的 workOrderTypeId 去 oderyconfig.js 找到对应配置
 *     条目的 fields 数组（type -> nameXx 翻译）。
 *
 * 用法（示例）：
 *   import { appendOrderLanguage } from './appendOrderLanguage.js';
 *   appendOrderLanguage({ token: adminToken, forceTenant: true }, 'id');
 *
 * 下次新开一个新语言站点时，只需：
 *   1. 在 tenantLanguageConfig.js 给新租户加语言配置
 *   2. 若该语言是新语言（如印尼语 id），在 languageConfig.js 的
 *      SUPPORTED_LANGUAGES 里加一条，并给 oderyconfig.js 每个 field 加
 *      对应的 nameXx 翻译、给 createOrder.js/createOrdersystem.js 的
 *      TRANSLATIONS 加对应语言的标题翻译
 *   3. 跑 appendOrderLanguage.test.js（见同目录）一次性补齐
 *
 * outLinks（外部链接类型专属，2026-12-29 3008 实测新增）：
 * "外部链接-已登陆/未登陆"（oderyconfig.js queryId:1）这两类工单没有普通
 * fields，只有 formTitles（显示名称）+ outLinks（外链名称+地址），所以除了
 * 上面的字段处理逻辑，还单独处理 outLinks，同样分"新建"和"更新"两种方式：
 *   - 新建：这条记录的 outLinks 整体是空数组（从未配置过任何外链）时，用
 *     oderyconfig.js 里配置的 outLinks 占位模板以 id:0 新建。模板里的 link
 *     只是占位（实测用的是 https://www.google.com/），创建后业务上仍需要
 *     运营到后台把 link 改成真实外链地址——脚本不负责也没有权限编造真实
 *     业务外链。
 *   - 更新：这条记录的 outLinks 已经非空（不管是运营手动配的还是脚本之前
 *     新建的），只补齐为空的 name 文本，绝不覆盖已存在的 link，也绝不再
 *     往里追加任何模板项。
 * 去重（用户 2026-12-29 明确要求，且实测踩过一次坑）：最初按 link 字符串
 * 精确比对判断"是否已存在"——但 https://www.google.com（用户手动填，无尾
 * 斜杠）和 https://www.google.com/（模板默认值，带尾斜杠）只差一个字符就
 * 被判成"不同的 link"，导致重复新建了一条外链，而且后端给新建那条分配的
 * id 和已存在那条完全相同（撞号），后续没法只更新/删除其中一条。所以去重
 * 判断不能靠比较 link 内容（URL 字符串天生不可靠：尾斜杠/协议大小写/查询
 * 参数顺序都可能让同一个地址被判定成"不同的"），只能靠"outLinks 数组是否
 * 为空"这个更粗但绝对可靠的信号——只要数组非空就说明这个类型已经创建过
 * 外链了，永远只做更新，绝不再新增任何条目，保证一个工单类型的创建只会
 * 发生一次。
 */
import { sleep } from 'k6';
import { logger } from '../../../../libs/utils/logger.js';
import { sendRequest, sendQueryRequest } from '../../common/request.js';
import { orderSystemConfig } from './oderyconfig.js';
import { TRANSLATIONS } from './createOrdersystem.js';

export const appendOrderLanguageTag = 'appendOrderLanguage';

/**
 * 根据 field 配置 + 目标语言 code 取字段名翻译
 * 命名约定：languageConfig.js 的语言 code 首字母大写拼到 "name" 后面
 * （如 id → nameId, es → nameEs, bn → nameBn, ur → nameUr）。
 * 取不到时一律 fallback 到 nameEn，绝不允许是空字符串——这正是本次
 * bug 的直接触发点：空字符串会被后端判定为"字段名未提供"。
 */
function getFieldName(field, lang) {
    if (!field) return '';
    const key = 'name' + lang.charAt(0).toUpperCase() + lang.slice(1);
    return field[key] || field.nameEn || field.type || '';
}

function isBlank(text) {
    return !text || String(text).trim() === '';
}

/**
 * @param {{token: string, forceTenant?: boolean}} data
 * @param {string} targetLang - 目标语言 code，如 'id'（须已在 SUPPORTED_LANGUAGES 中登记）
 * @returns {{success: boolean, tag: string, message: string, successCount: number, failedCount: number, skippedCount: number}}
 */
export function appendOrderLanguage(data, targetLang, options) {
    const token = data && data.token;
    const forceTenant = data && data.forceTenant !== undefined ? data.forceTenant : true;
    const limit = options && options.limit;
    const onlyIds = options && options.onlyIds;

    if (!token) {
        logger.error(`[${appendOrderLanguageTag}] Token 不存在，无法追加语言`);
        return { success: false, tag: appendOrderLanguageTag, message: 'Token 不存在', successCount: 0, failedCount: 0, skippedCount: 0 };
    }
    if (!targetLang) {
        logger.error(`[${appendOrderLanguageTag}] 未指定目标语言`);
        return { success: false, tag: appendOrderLanguageTag, message: '未指定目标语言', successCount: 0, failedCount: 0, skippedCount: 0 };
    }

    let successCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    const pageRes = sendQueryRequest(
        { pageNo: 1, pageSize: 200 },
        '/api/TenantForm/GetPageList', appendOrderLanguageTag, false, token, forceTenant
    );
    const allList = (pageRes && pageRes.list) || [];
    let enabledList = allList.filter((item) => item.state === 1);
    if (onlyIds && onlyIds.length) {
        enabledList = enabledList.filter((item) => onlyIds.indexOf(item.id) !== -1);
    }
    if (limit) {
        enabledList = enabledList.slice(0, limit);
    }

    logger.info(`[${appendOrderLanguageTag}] ========== 查到 ${allList.length} 条记录，其中启用 ${allList.filter((item) => item.state === 1).length} 条，本次处理 ${enabledList.length} 条，补全语言 "${targetLang}" ==========`);

    for (let i = 0; i < enabledList.length; i++) {
        const item = enabledList[i];
        const formId = item.id;
        const typeName = item.workOrderTypeName;

        logger.info(`[${appendOrderLanguageTag}] [${i + 1}/${enabledList.length}] 处理 id=${formId} "${typeName}" (workOrderTypeId=${item.workOrderTypeId})...`);

        let detail = sendRequest({ id: formId }, '/api/TenantForm/Get', appendOrderLanguageTag, false, token, forceTenant);
        if (detail && detail.msgCode === 13) {
            sleep(1);
            detail = sendRequest({ id: formId }, '/api/TenantForm/Get', appendOrderLanguageTag, false, token, forceTenant);
        }
        if (!detail || !detail.translationData) {
            logger.error(`[${appendOrderLanguageTag}] id=${formId} "${typeName}" 查详情失败，跳过`);
            failedCount++;
            sleep(0.3);
            continue;
        }

        // GetPageList 返回的 item 不带 isLoginForm（JSON.stringify 会把这个
        // undefined 属性整个丢掉，导致提交时 payload 里根本没有 isLoginForm 字段
        // ——这正是 2026-12-29 实测确认的"假成功"根因：后端缺这个字段时，没有
        // 真正更新到预期那条记录，查询回来内容仍是空壳）。Get 详情接口的 detail
        // 才是可靠来源，必须用它，不能用 item.isLoginForm。
        //
        // 坑（2026-12-29 实测确认）：早前误用 Create 接口批量追加语言时产生的
        // 脏数据记录，detail.isLoginForm 全部被静默写成了 0（无论原本该是 0
        // 还是 1），不能再拿它做候选匹配或者原样回填——必须以匹配到的
        // config.isLoginForm 为准向下纠正。
        const rawIsLoginForm = detail.isLoginForm;

        const idEntry = detail.translationData.find((t) => t.language === targetLang);

        // 同一个 workOrderTypeId 在 oderyconfig.js 里可能有「已登录/未登录」两条
        // 配置（如“一对一客服-已登陆”/“一对一客服-未登陆”），两者的字段集合可能
        // 不同（如“一对一客服-未登陆”比“已登陆”多一个 UserName 字段），选错一条
        // 会导致字段缺失/多余，必须选对。
        // 优先级（从最可靠到最不可靠）：
        //   1. 若这条记录已经有目标语言的标题文本（idEntry.formTitles.text 非空，
        //      常见于“标题写对了、字段是空壳”的脏数据），该标题文本本身没有被
        //      isLoginForm 污染，反查哪个候选的 TRANSLATIONS[c.name][targetLang]
        //      与之逐字相同，即为精确匹配。
        //   2. 否则用 detail.isLoginForm 精确匹配（仅适用于从未被脏数据污染过的
        //      正常记录）。
        //   3. 都不行时才退回「字段 type 集合交集打分」兜底。
        const candidates = (orderSystemConfig || []).filter((c) => c.queryId === item.workOrderTypeId);
        const baseTransForMatch = detail.translationData.find((t) => t.language === 'en') || detail.translationData[0];
        const actualTypes = ((baseTransForMatch && baseTransForMatch.fields) || []).map((f) => f.type);
        let config = candidates[0];
        if (candidates.length > 1) {
            const existingTitleText = idEntry && idEntry.formTitles && !isBlank(idEntry.formTitles.text) ? idEntry.formTitles.text : null;
            const titleMatch = existingTitleText
                ? candidates.find((c) => {
                      const t = TRANSLATIONS[c.name];
                      return t && t[targetLang] === existingTitleText;
                  })
                : null;
            if (titleMatch) {
                config = titleMatch;
            } else {
                const exactMatch = candidates.find((c) => c.isLoginForm === rawIsLoginForm);
                if (exactMatch) {
                    config = exactMatch;
                } else {
                    let bestScore = -1;
                    for (const c of candidates) {
                        const cfgTypes = (c.fields || []).map((f) => f.type);
                        const score = cfgTypes.filter((t) => actualTypes.indexOf(t) !== -1).length - Math.abs(cfgTypes.length - actualTypes.length);
                        if (score > bestScore) {
                            bestScore = score;
                            config = c;
                        }
                    }
                }
            }
        }

        // 纠正 isLoginForm：脏数据记录自身的值不可信，以匹配到的 config 为准；
        // 正常记录（没有候选歧义、config.isLoginForm 未定义）则保持原值不动。
        const isLoginForm = config && config.isLoginForm !== undefined ? config.isLoginForm : rawIsLoginForm;

        // TRANSLATIONS 字典按 oderyconfig.js 的 config.name 为 key（部分带
        // “-已登陆/-未登陆”后缀），不是后台的 workOrderTypeName，优先用 config.name 查。
        const translation = TRANSLATIONS[config ? config.name : typeName] || TRANSLATIONS[typeName];
        if (!translation) {
            logger.error(`[${appendOrderLanguageTag}] id=${formId} "${typeName}" 没有翻译配置(createOrdersystem.js TRANSLATIONS)，跳过`);
            failedCount++;
            sleep(0.3);
            continue;
        }
        const titleText = translation[targetLang] || translation.en;

        let newFields;
        let newTitleText;
        let needUpdate = false;

        // isLoginForm 被脏数据污染、这次要纠正为正确值 → 必须提交一次更新，
        // 否则即使标题/字段都已完整，这条记录也会永远停留在错误的分类下。
        if (isLoginForm !== rawIsLoginForm) needUpdate = true;

        if (idEntry) {
            // 已存在该语言：只补空的，非空的保留原值
            newTitleText = isBlank(idEntry.formTitles && idEntry.formTitles.text) ? titleText : idEntry.formTitles.text;
            if (isBlank(idEntry.formTitles && idEntry.formTitles.text)) needUpdate = true;

            const existingFields = idEntry.fields || [];
            const existingFieldTypes = existingFields.map((f) => f.type);
            const configFieldTypes = (config && (config.fields || []).map((f) => f.type)) || [];
            // 对比 config.fields 与这条记录实际已有的字段类型，找出缺失的类型。
            // 这覆盖两种脏数据场景：①fields 整体是空数组（全部缺失）；
            // ②fields 非空但只有部分字段（如本次实测 id=300349，Create 误用
            // 批量跑时只有 2/3 个字段被意外保留，缺第 3 个 PhoneEmailCaptcha
            // ——此前旧逻辑只遍历 idEntry.fields 本身，永远发现不了"还缺一个
            // config 里有、这条记录没有"的字段，必须显式做差集才能发现）。
            const missingFieldTypes = config ? configFieldTypes.filter((t) => existingFieldTypes.indexOf(t) === -1) : [];

            if (config && missingFieldTypes.length > 0) {
                // 根因（2026-12-29 实测确认，.scratch/testFormTitleIdHypothesis.tmp.js
                // + testBatchFieldsAfterFix.tmp.js 两次独立验证）：早前以为"Update
                // 接口一次调用最多只能新建 1 个全新字段"（同时提交 2+ 个 id:0 的
                // 新字段会报 {"code":11,"msg":"Database exception","msgCode":181}），
                // 但这个假设是错的——真正根因是 formTitles.id 被写死成了 0。
                // 这条记录的 formTitles 早就存在真实 id（非 0），提交时如果强行写
                // id:0，后端会把它当成"新建一条 formTitles"处理，和已存在的那条
                // 产生唯一键冲突，于是报 Database exception；和同一次提交里新建
                // 几个字段完全无关。只要 formTitles.id 复用 idEntry.formTitles.id
                // （而不是硬编码 0），哪怕一次性提交多个 id:0 的新字段也能正常成功
                // （验证：对一条全新记录一次提交 2 个新字段，field.id/name.id 都
                // 是全新分配的真实值，不是假成功）。
                //
                // field.id:0 代表"在这条记录下新建一个字段"，name.id:0 代表
                // "新建这个字段的翻译文本"——这个写法本身没问题，不需要逐个循环，
                // 直接把所有缺失字段类型一次性拼进 fields 数组，走下面统一的
                // newFields 构造 + 一次提交即可。
                needUpdate = true;

                // 已有字段：保留真实 id，顺便把为空的 name.text 也一并补上
                // （这些都带着真实 id，不是"新建"，和新增缺失字段合并到同一次
                // 提交里是安全的）。
                const keptFields = existingFields.map((f) => {
                    const cfgField = config.fields.find((cf) => cf.type === f.type);
                    const text = !isBlank(f.name && f.name.text) ? f.name.text : getFieldName(cfgField, targetLang);
                    return {
                        id: f.id,
                        name: { id: (f.name && f.name.id) || 0, text },
                        type: f.type,
                        isRequired: f.isRequired !== undefined ? f.isRequired : 1,
                        isDefault: true
                    };
                });
                const addedFields = missingFieldTypes.map((missingType) => {
                    const cfgField = config.fields.find((cf) => cf.type === missingType);
                    return {
                        id: 0,
                        name: { id: 0, text: getFieldName(cfgField, targetLang) },
                        type: missingType,
                        isRequired: 1,
                        isDefault: false
                    };
                });
                newFields = keptFields.concat(addedFields);
            } else if (existingFields.length > 0) {
                // 字段类型已完整（无缺失），只需要补齐为空的 name.text——都是
                // 已有真实 id，不涉及"新建"，一次性提交是安全的。
                newFields = existingFields.map((f) => {
                    const alreadyFilled = !isBlank(f.name && f.name.text);
                    if (alreadyFilled) {
                        return { id: f.id, name: { id: f.name.id || 0, text: f.name.text }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true };
                    }
                    needUpdate = true;
                    const cfgField = config && (config.fields || []).find((cf) => cf.type === f.type);
                    return { id: f.id, name: { id: 0, text: getFieldName(cfgField, targetLang) }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true };
                });
            } else {
                newFields = [];
            }
        } else {
            // 完全没有该语言（2026-12-29 3004 多语言站点实测确认，重要结论）：
            // 这条记录的 translationData 数组里压根没有这个 language 的坑位——
            // 不是"坑位存在但内容为空"（那是上面 idEntry 非空的分支），是"坑位
            // 从未被创建过"。
            //
            // 曾经以为这种情况也能走"新建"：一开始从 en（或第一条）借用字段的
            // 真实 field.id 去拼这条全新语言的 fields，结果报
            //   {"msgCode":11057,"msg":"The form title and field names must be
            //    provided in the currently selected display language."}
            // 以为是 field.id 不该跨语言复用，改成参照 createOrdersystem.js（Create
            // 接口新建工单类型时，buildFields() 对每个语言的每个 field 顶层 id 都是
            // 0）把 field.id 也改成 0 ——还是同一个 11057。又尝试把这条记录现有的
            // 全部 language（含它本身也是空壳的 id 语言）连同新增的这条一起提交，
            // 变成另一个错误 {"msgCode":181,"msg":"Database exception"}。
            // 换了三种 payload 写法、两种报错，结论是：这不是 payload 内容写得
            // 对不对的问题，是 /api/TenantForm/Update 这个接口本身的能力边界——
            // 它只能"更新/填充已经存在的坑位"，不能"给一条记录开通一个全新语言
            // 的坑位"。真正支持"一次性新建全部语言坑位"的只有 Create 接口（见
            // createOrdersystem.js），但那是新建一整条全新的工单类型记录，不能
            // 拿来给已存在的记录追加语言——硬套的话会产生重复的工单类型（脏数据，
            // 2026-12-29 之前已经踩过一次这个坑，见文件顶部"接口踩坑"说明）。
            //
            // 所以这种情况不是脚本的 bug，是这条记录在这个语言上本来就没有被
            // 预置过坑位——如实报告、跳过，不再尝试构造一个后端必然拒绝的
            // payload。要真正给这条记录开通一个新语言坑位，需要确认后端是否有
            // 专门的"新增语言坑位"接口/后台功能，这超出本脚本"只更新已存在记录"
            // 的职责边界。
            logger.warn(`[${appendOrderLanguageTag}] ⚠️ id=${formId} "${typeName}" 在 translationData 里完全没有 "${targetLang}" 语言的坑位（不是内容为空，是坑位本身不存在），/api/TenantForm/Update 无法新增坑位，跳过（需要确认是否有其他渠道能给这条记录开通这个语言）`);
            skippedCount++;
            sleep(0.3);
            continue;
        }

        // outLinks 处理（2026-12-29，3008 "外部链接"类型实测新增）：仅对
        // oderyconfig.js 里配了 outLinks 模板的工单类型生效（目前只有"外部
        // 链接-已登陆/未登陆"两条，queryId:1），其余类型 config.outLinks 始终
        // 是 undefined，templateOutLinks 为空数组，下面的新建分支天然不触发，
        // 不影响其他类型。
        //
        // 两种方式，和 fields 的处理思路完全对称：
        //   ① 更新：这条记录已经存在 outLinks（哪怕只有 1 条），保留真实
        //      id/link 不动，只补齐为空的 name 文本——绝不覆盖运营手动填的
        //      link，那是纯业务数据，脚本没有权限改；也绝不往已有外链的记录
        //      里再新增任何模板项。
        //   ② 新建：这条记录的 outLinks 整体是空数组（从未配置过任何外链）
        //      时，才用 config.outLinks 模板以 id:0 新建。
        //
        // 去重坑（2026-12-29 实测踩中，用户明确要求修复）：最初按 link 字符串
        // 精确比对判断"是否已存在"——但 https://www.google.com（用户手动填，
        // 无尾斜杠）和 https://www.google.com/（模板默认值，带尾斜杠）只是
        // 多了一个字符就被判定成"不同的 link"，导致对 id=300264 重复新建了
        // 一条几乎一样的 Google 外链，而且这条新建的 outLink 被后端分配了和
        // 已存在那条完全相同的 id（618168 撞号），后续根本没法只更新/删除
        // 其中一条。教训：URL 字符串比较天生不可靠（尾斜杠/协议大小写/查询
        // 参数顺序都可能导致误判），"一个工单类型的创建只允许发生一次"这个
        // 约束不能靠比较 link 内容来保证，只能靠"outLinks 数组是否为空"这个
        // 更粗但绝对可靠的信号——只要数组非空，不管里面具体是什么内容，都说明
        // 这个类型已经创建过外链了，永远只做更新，绝不再新增任何条目。
        const existingOutLinks = (idEntry && idEntry.outLinks) || [];
        const templateOutLinks = (config && config.outLinks) || [];
        let newOutLinks;
        if (existingOutLinks.length > 0) {
            newOutLinks = existingOutLinks.map((o) => {
                const alreadyFilled = !isBlank(o.name);
                if (!alreadyFilled) needUpdate = true;
                return { id: o.id, name: alreadyFilled ? o.name : (templateOutLinks[0] ? templateOutLinks[0].name : o.name), link: o.link };
            });
        } else if (templateOutLinks.length > 0) {
            needUpdate = true;
            newOutLinks = templateOutLinks.map((t) => ({ id: 0, name: t.name, link: t.link }));
        } else {
            newOutLinks = [];
        }

        if (!needUpdate) {
            logger.info(`[${appendOrderLanguageTag}] id=${formId} "${typeName}" 该语言内容已完整，跳过`);
            skippedCount++;
            sleep(0.3);
            continue;
        }

        const payload = {
            id: formId,
            // 实测确认：此处 type 必须传 workOrderTypeId（用户手动保存的真实成功
            // payload 里 type:12 = 该工单类型的 workOrderTypeId），不是 GetPageList
            // 返回的 item.type 字段（含义不同，传它会报 "The field Type is invalid"）。
            type: item.workOrderTypeId,
            iconPath: detail.iconPath || item.iconPath || '',
            // 必须传真实的 isLoginForm（不能漏传，undefined 会被 JSON.stringify
            // 丢弃），且脏数据记录要用上方纠正过的值，不能是 detail 原始值
            // （见上方 rawIsLoginForm/isLoginForm 两个变量的注释）。
            isLoginForm,
            dailySubmissionLimit: item.dailySubmissionLimit || 0,
            state: 1,
            sort: item.sort,
            // 关键修复（2026-12-29 实测确认）：sendRequest 内部默认把顶层 language
            // 拼成 timeData.language（3008 这类未在 getTimeRandom 里特殊配置的租户
            // 会 fallback 成 'en'），而不是本次真正要写的 targetLang('id')。
            // 此前 38 条"成功"(msgCode:0)实际上是静默假成功：后端按顶层 language
            // 去匹配要落库的那条 translationData，匹配不到 'en' 就什么都没真正写入
            // ——这里必须显式把顶层 language 对齐成 targetLang，否则无论
            // translationData 里传的 language 是什么都不会真正生效。
            language: targetLang,
            translationData: [
                {
                    language: targetLang,
                    // 关键修复（2026-12-29 实测确认）：formTitles.id 必须复用已存在的
                    // 真实 id（idEntry.formTitles.id），不能硬编码成 0——否则后端会把
                    // 它当成"新建一条 formTitles"，和已存在的那条产生唯一键冲突，报
                    // Database exception。只有 idEntry 完全不存在（这条语言此前从未
                    // 保存过）时，才应该是 0（真正的新建）。
                    formTitles: { id: (idEntry && idEntry.formTitles && idEntry.formTitles.id) || 0, text: newTitleText },
                    fields: newFields,
                    outLinks: newOutLinks
                }
            ],
            fieldIdsToRemove: []
        };

        // 关键修复（2026-12-29，浏览器 Network 面板实测确认）：真正的"更新已存在
        // 工单类型"接口是 /api/TenantForm/Update，不是 /api/TenantForm/Create！
        // 此前误以为"Create 接口 + 带 id 字段 = 更新模式"，实际上 Create 接口无论
        // 是否带 id 都会新建一条记录（这正是脏数据/假成功的根本原因，46 条
        // 重复记录都是这么产生的）。本脚本只负责"更新"语义，不负责新建
        // ——新建工单类型请用 createOrder.js / createOrdersystem.js。
        let result = sendRequest(payload, '/api/TenantForm/Update', appendOrderLanguageTag, false, token, forceTenant);
        if (result && result.msgCode === 13) {
            logger.warn(`[${appendOrderLanguageTag}] 提交限流，1s 后重试...`);
            sleep(1);
            result = sendRequest(payload, '/api/TenantForm/Update', appendOrderLanguageTag, false, token, forceTenant);
        }

        const ok = !!(result && result.msgCode === 0);
        if (ok) {
            successCount++;
            logger.info(`[${appendOrderLanguageTag}] ✅ id=${formId} "${typeName}" 补全 "${targetLang}" 翻译成功`);
        } else {
            failedCount++;
            logger.error(`[${appendOrderLanguageTag}] ❌ id=${formId} "${typeName}" 补全 "${targetLang}" 翻译失败: ${result ? JSON.stringify(result) : '无响应'}`);
        }

        sleep(1.5);
    }

    logger.info(`[${appendOrderLanguageTag}] ========== 完成: 成功=${successCount}, 失败=${failedCount}, 跳过=${skippedCount} ==========`);

    return {
        success: failedCount === 0,
        tag: appendOrderLanguageTag,
        message: `补全语言 "${targetLang}" 完成: 成功=${successCount}, 失败=${failedCount}, 跳过=${skippedCount}`,
        successCount,
        failedCount,
        skippedCount
    };
}
