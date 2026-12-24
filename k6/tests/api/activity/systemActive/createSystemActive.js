import { logger } from '../../../../libs/utils/logger.js';
import { sendRequest, sendQueryRequest } from '../../common/request.js';
import { systemJumpType } from '../../common/type.js';
import { uploadFile } from '../../uploadFile/uploadSystemActive.js';
import { AdminLogin } from '../../login/adminlogin.test.js';
import { getActiveLangs } from '../../../../config/languageConfig.js';
import { check, sleep } from 'k6';

/**
 * ⚠️⚠️⚠️ 高风险警告（2026-12-23质量改造批次补充，非新增风险——这是已知事实首次
 * 写进代码注释）：
 * 本脚本的 updateSystemActivity() 调用 /api/ActivityInformation/Update、
 * enableSystemActive() 调用 /api/ActivityInformation/UpdateState，都是"先查出
 * 已有记录的 id，再覆盖字段"模式，不是新建。只有找不到对应 pageType 记录时才会
 * 走 addSystemActivity() 的 /Add 新建分支。
 * 这意味着：只要当前租户后台已经配置过系统活动（绝大多数测试/生产环境都有），
 * 运行本脚本会直接覆盖这些已有记录的 imgUrl/title/sort 等字段，没有任何备份机制，
 * 覆盖后无法回滚。历史上曾因此类"集团优先/请求级降级"改造相关的联动操作，误覆盖
 * 过约 54 条生产记录且至今未能恢复（见 memory
 * group-priority-per-request-fallback-progress）。
 * 运行前务必确认：(1) 当前 TENANT_ID 指向的确实是可以接受被覆盖的测试环境；
 * (2) 不要在没有必要的情况下反复/批量跑这个脚本——每跑一次就是一次真实覆盖，
 * 不是幂等的"检查性"操作。
 */

export const createSystemActiveTag = 'createSystemActive';

// 用于收集系统活动ID
export const systemActiveIds = [];

/**
 * 安全地获取错误信息
 * @param {*} error 错误对象
 * @returns {string} 错误信息字符串
 */
function getErrorMessage(error) {
    if (!error) return '未知错误';
    if (typeof error === 'string') return error;
    if (error.message) return error.message;
    return String(error);
}

/**
 * 创建系统活动
 * @param {*} data 
 * @returns {Object} 创建结果
 * 
 * 返回格式说明：
 * - success: true  表示活动创建成功
 * - success: false 表示跳过该活动，不进行创建
 */
export function createSystemActive(data) {
    logger.info(`[${createSystemActiveTag}] 开始创建系统活动`);

    try {
        // 必须接收 data 参数来拿 token
        let token = data.token;

        if (!token) {
            logger.error(`[${createSystemActiveTag}] Token 不存在，尝试重新登录...`);
            token = AdminLogin(true);
            if (!token) {
                logger.error(`[${createSystemActiveTag}] 登录失败，无法创建系统活动`);
                return {
                    success: false,
                    tag: createSystemActiveTag,
                    message: 'Token 不存在且登录失败，跳过系统活动创建'
                };
            }
        }

        // 获取所有激活的语言
        const languages = getActiveLangs();
        logger.info(`[${createSystemActiveTag}] 将为以下语言创建系统活动: ${languages.join(', ')}`);

        let totalSuccess = 0;
        let totalSkip = 0;

        // 为每种语言创建系统活动
        for (let langIndex = 0; langIndex < languages.length; langIndex++) {
            const language = languages[langIndex];
            logger.info(`\n[${createSystemActiveTag}] ========== 创建${language}语言的系统活动 (${langIndex + 1}/${languages.length}) ==========`);

            // 创建临时data对象，包含当前语言
            const langData = { ...data, language: language };

            // 第一步：查询系统活动列表，获取活动ID
            const activityList = querySystemActivities(langData);
            if (!activityList || activityList.length === 0) {
                logger.error(`[${createSystemActiveTag}] 查询${language}语言的系统活动列表失败`);
                totalSkip++;
                continue;
            }

            logger.info(`[${createSystemActiveTag}] 查询到 ${activityList.length} 个${language}语言的系统活动`);

            // 第二步：逐个上传图片并更新活动
            let successCount = 0;
            let skipCount = 0;

            // 可选排除名单：-e EXCLUDE_PAGETYPES=28,29 可临时跳过指定pageType，
            // 不触碰其现有后台记录(systemJumpType本身保留完整清单，不用为临时排除改数组)。
            const excludePageTypes = (__ENV.EXCLUDE_PAGETYPES || '')
                .split(',').map((s) => s.trim()).filter(Boolean).map(Number);

            for (let i = 0; i < systemJumpType.length; i++) {
                const jumpTypeItem = systemJumpType[i];
                if (excludePageTypes.includes(jumpTypeItem.pageType)) {
                    logger.info(`[${createSystemActiveTag}] pageType=${jumpTypeItem.pageType} 在EXCLUDE_PAGETYPES中，跳过(不触碰)`);
                    continue;
                }
                const filePath = `../uploadFile/img/systemActive/${jumpTypeItem.pageType}.png`;

                // 找到对应的活动；找不到时(并非所有商户后台都预置了全部pageType的记录)
                // 走Add新建而不是跳过，见下方新增/更新分支。
                const activity = activityList.find(a => a.pageType === jumpTypeItem.pageType);

                logger.info(`[${createSystemActiveTag}] [${i + 1}/${systemJumpType.length}] 处理活动: ${jumpTypeItem.title}`);

                // 上传图片（只在第一次上传，后续语言复用）
                let imgUrl = null;
                if (langIndex === 0) {
                    try {
                        const uploadRes = uploadFile(filePath, token);
                        if (uploadRes && uploadRes.status === 200) {
                            const uploadData = JSON.parse(uploadRes.body);
                            if (uploadData.code === 0 && uploadData.data && uploadData.data.length > 0) {
                                imgUrl = uploadData.data[0].src;
                                logger.info(`[${createSystemActiveTag}] 图片上传成功: ${jumpTypeItem.pageType}.png`);
                                // 缓存图片URL供其他语言使用
                                jumpTypeItem.cachedImgUrl = imgUrl;
                            }
                        }
                    } catch (uploadError) {
                        const errorMsg = getErrorMessage(uploadError);
                        logger.error(`[${createSystemActiveTag}] 图片上传失败: ${jumpTypeItem.title}, 错误: ${errorMsg}`);
                        skipCount++;
                        continue;
                    }
                } else {
                    // 使用缓存的图片URL
                    imgUrl = jumpTypeItem.cachedImgUrl;
                }

                if (!imgUrl) {
                    logger.error(`[${createSystemActiveTag}] 图片URL不存在: ${jumpTypeItem.title}，跳过该活动`);
                    skipCount++;
                    continue;
                }

                if (activity) {
                    // 已存在该pageType的记录，走Update
                    const updateResult = updateSystemActivity(langData, activity.id, imgUrl, jumpTypeItem, i);
                    if (updateResult) {
                        successCount++;
                        logger.info(`[${createSystemActiveTag}] 活动更新成功: ${jumpTypeItem.title}`);
                    } else {
                        logger.error(`[${createSystemActiveTag}] 活动更新失败: ${jumpTypeItem.title}`);
                        skipCount++;
                    }
                } else {
                    // 该pageType在当前语言下还没有记录，走Add新建(2026-11-23实现，payload字段
                    // 依据用户提供的真实抓包：现金雨/全名召回手动Add成功的那两次调用)
                    logger.warn(`[${createSystemActiveTag}] 未找到 pageType=${jumpTypeItem.pageType} 的活动，走Add新建`);
                    const addResult = addSystemActivity(langData, imgUrl, jumpTypeItem, i);
                    if (addResult) {
                        successCount++;
                        logger.info(`[${createSystemActiveTag}] 活动新建成功: ${jumpTypeItem.title}`);
                        // Add接口响应不返回新记录id，重新查一次才能拿到id，供下面"启用"步骤使用
                        sleep(0.5);
                        const refreshedList = querySystemActivities(langData);
                        const newActivity = refreshedList.find(a => a.pageType === jumpTypeItem.pageType);
                        if (newActivity) {
                            activityList.push(newActivity);
                        } else {
                            logger.warn(`[${createSystemActiveTag}] 新建后重新查询仍未找到 pageType=${jumpTypeItem.pageType}，本次启用步骤将跳过该活动`);
                        }
                    } else {
                        logger.error(`[${createSystemActiveTag}] 活动新建失败: ${jumpTypeItem.title}`);
                        skipCount++;
                    }
                }

                // 每次操作后睡眠0.5秒，避免触发频率限制
                sleep(0.5);
            }

            logger.info(`[${createSystemActiveTag}] ${language}语言活动更新完成，成功: ${successCount}, 跳过: ${skipCount}`);

            // 第三步：等待3秒后启用所有活动(排除名单同样生效，EXCLUDE_PAGETYPES里的活动
            // 完全不触碰，即便"启用"本身对已是state=1的活动是幂等操作)
            sleep(3);
            const activityListToEnable = excludePageTypes.length > 0
                ? activityList.filter((a) => !excludePageTypes.includes(a.pageType))
                : activityList;
            const enableResult = enableSystemActivities(langData, activityListToEnable);

            totalSuccess += successCount;
            totalSkip += skipCount;

            // 语言之间间隔2秒
            if (langIndex < languages.length - 1) {
                logger.info(`[${createSystemActiveTag}] 等待2秒后处理下一个语言...`);
                sleep(2);
            }
        }

        logger.info(`\n[${createSystemActiveTag}] ========== 所有语言的系统活动创建完成 ==========`);
        logger.info(`[${createSystemActiveTag}] 总成功: ${totalSuccess}, 总跳过: ${totalSkip}`);

        return {
            success: totalSuccess > 0,
            tag: createSystemActiveTag,
            message: `系统活动创建完成，成功: ${totalSuccess}, 跳过: ${totalSkip}`,
            systemActiveIds: [...systemActiveIds]
        };

    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createSystemActiveTag}] 创建系统活动时发生错误: ${errorMsg}`);
        return {
            success: false,
            tag: createSystemActiveTag,
            message: `创建系统活动失败: ${errorMsg}`
        };
    }
}

/**
 * 查询系统活动列表
 * @param {*} data 
 * @returns {Array} 系统活动列表
 */
function querySystemActivities(data) {
    const token = data.token;
    const language = data.language || "en"; // 从data中读取语言，默认英语
    const api = '/api/ActivityInformation/GetPageList';
    const payload = {
        pageNo: 1,
        pageSize: 50,
        sysLanguage: language,
        orderBy: "Desc"
        // 注意：不要添加 activityType 参数，会导致查询结果为空
    };

    try {
        logger.info(`[${createSystemActiveTag}] 开始查询系统活动列表，语言: ${language}...`);
        logger.info(`[${createSystemActiveTag}] 查询参数: ${JSON.stringify(payload)}`);

        let result = sendQueryRequest(payload, api, createSystemActiveTag, false, token, true);

        // 打印原始响应用于调试
        logger.info(`[${createSystemActiveTag}] 查询响应类型: ${typeof result}`);
        if (result) {
            const resultStr = JSON.stringify(result);
            logger.info(`[${createSystemActiveTag}] 查询响应长度: ${resultStr.length}`);
            logger.info(`[${createSystemActiveTag}] 查询响应前500字符: ${resultStr.substring(0, 500)}`);
        } else {
            logger.error(`[${createSystemActiveTag}] 查询响应为空或null`);
            return [];
        }

        if (typeof result !== 'object') {
            try {
                result = JSON.parse(result);
            } catch (parseError) {
                logger.error(`[${createSystemActiveTag}] JSON解析失败: ${parseError.message}`);
                return [];
            }
        }

        const activityList = [];

        // 检查多种可能的响应格式
        let dataList = null;
        if (result && result.list && Array.isArray(result.list)) {
            dataList = result.list;
        } else if (result && result.data && Array.isArray(result.data)) {
            dataList = result.data;
        } else if (result && result.data && result.data.list && Array.isArray(result.data.list)) {
            dataList = result.data.list;
        } else if (Array.isArray(result)) {
            dataList = result;
        }

        if (dataList && dataList.length > 0) {
            logger.info(`[${createSystemActiveTag}] 查询到 ${dataList.length} 条系统活动记录`);

            dataList.forEach(item => {
                activityList.push({
                    id: item.id,
                    pageType: item.pageType,
                    title: item.titile || item.title
                });
                systemActiveIds.push(item.id);
            });
        } else {
            logger.warn(`[${createSystemActiveTag}] 查询结果为空或没有list字段，语言: ${language}`);
            logger.warn(`[${createSystemActiveTag}] 响应结构: ${JSON.stringify(Object.keys(result || {}))}`);
            //logger.warn(`[${createSystemActiveTag}] 完整响应: ${JSON.stringify(result)}`);
        }

        return activityList;

    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createSystemActiveTag}] 查询系统活动列表时发生错误: ${errorMsg}`);
        return [];
    }
}

/**
 * 更新单个系统活动
 * @param {*} data 
 * @param {string} activityId 活动ID
 * @param {string} imgUrl 图片URL
 * @param {Object} jumpTypeItem 跳转类型信息
 * @param {number} sortIndex 排序值
 * @returns {boolean} 更新是否成功
 */
function updateSystemActivity(data, activityId, imgUrl, jumpTypeItem, sortIndex) {
    const token = data.token;
    const language = data.language || "en"; // 从data中读取语言，默认英语
    const api = '/api/ActivityInformation/Update';

    const payload = {
        "imgUrl": imgUrl,
        "informationType": 2,
        "title": jumpTypeItem.title,
        "sort": sortIndex,
        "displayTarget": 1,
        "pageType": jumpTypeItem.pageType,
        "pageId": 0,
        "sysLanguage": language,
        "id": activityId,
        "content": "",
    };

    try {
        const result = sendRequest(payload, api, createSystemActiveTag, false, token, true);
        const ok = !!result;
        // 这是覆盖式写操作(查现有id再覆盖字段)，所有调用场景都预期应该成功，
        // 没有"预期失败"的语境，补基础健康检查，避免失败只停留在日志文字里
        check(result, { [`[${createSystemActiveTag}] 更新系统活动应成功(覆盖式写操作)`]: () => ok });
        return ok;
    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createSystemActiveTag}] 更新系统活动请求异常: ${errorMsg}`);
        return false;
    }
}

/**
 * 新增单个系统活动(该pageType在当前语言下还没有后台记录时调用，而不是跳过)
 * 字段依据：2026-11-23用户提供的真实抓包payload——"现金雨"/"全名召回"两次手动Add调用，
 * 均响应{"code":0,"msg":"Succeed","msgCode":0}成功。相比updateSystemActivity的payload，
 * 多了badge/categoryIds/vendorCode/gameCode/displayDetail这几个字段，没有id/pageId
 * (新建没有已有id)。random/signature/timestamp/language由sendRequest统一处理，这里不用管。
 * @param {*} data
 * @param {string} imgUrl 图片URL
 * @param {Object} jumpTypeItem 跳转类型信息
 * @param {number} sortIndex 排序值
 * @returns {boolean} 新增是否成功
 */
function addSystemActivity(data, imgUrl, jumpTypeItem, sortIndex) {
    const token = data.token;
    const language = data.language || "en"; // 从data中读取语言，默认英语
    const api = '/api/ActivityInformation/Add';

    const payload = {
        "imgUrl": imgUrl,
        "informationType": 2,
        "title": jumpTypeItem.title,
        "sort": sortIndex,
        "displayTarget": 1,
        "pageType": jumpTypeItem.pageType,
        "badge": 0,
        "categoryIds": [],
        "vendorCode": "",
        "gameCode": "",
        "sysLanguage": language,
        "content": "",
        "displayDetail": "",
    };

    try {
        const result = sendRequest(payload, api, createSystemActiveTag, false, token, true);
        const ok = !!result;
        check(result, { [`[${createSystemActiveTag}] 新增系统活动应成功`]: () => ok });
        return ok;
    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createSystemActiveTag}] 新增系统活动请求异常: ${errorMsg}`);
        return false;
    }
}

/**
 * 启用系统活动
 * @param {*} data
 * @param {Array} activityList 活动列表
 * @returns {boolean} 启用是否成功
 */
function enableSystemActivities(data, activityList) {
    const token = data.token;
    const language = data.language || "en"; // 从data中读取语言，默认英语

    let allSuccess = true;
    let successCount = 0;

    activityList.forEach(activity => {
        try {
            const result = enableSystemActive(data, activity.id, 1, language);
            if (result) {
                successCount++;
                logger.info(`[${createSystemActiveTag}] 启用系统活动成功 ID: ${activity.id}`);
            } else {
                logger.error(`[${createSystemActiveTag}] 启用系统活动失败 ID: ${activity.id}`);
                allSuccess = false;
            }

            // 每次启用后睡眠0.5秒，避免触发频率限制
            sleep(0.5);
        } catch (error) {
            const errorMsg = getErrorMessage(error);
            logger.error(`[${createSystemActiveTag}] 启用系统活动异常 ID: ${activity.id}, 错误: ${errorMsg}`);
            allSuccess = false;
        }
    });

    logger.info(`[${createSystemActiveTag}] 系统活动启用完成，成功: ${successCount}/${activityList.length}`);

    return allSuccess;
}

/**
 * 启用单个系统活动
 * @param {*} data 
 * @param {string} id 活动id
 * @param {number} state 活动状态，1表示启动，0表示关闭
 * @param {string} sysLanguage 语言，默认 en
 * @returns {boolean} 启用是否成功
 */
function enableSystemActive(data, id, state, sysLanguage) {
    const token = data.token;
    const api = '/api/ActivityInformation/UpdateState';
    const payload = {
        id,
        state,
        sysLanguage,
    };

    try {
        const result = sendRequest(payload, api, createSystemActiveTag, false, token, true);
        const ok = !!result;
        // 这一步同样是覆盖式写操作(UpdateState)，且紧跟在createSystemActive主流程
        // 末尾统一执行，预期应该全部成功，补基础健康检查
        check(result, { [`[${createSystemActiveTag}] 启用系统活动应成功(覆盖式写操作)`]: () => ok });
        return ok;
    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createSystemActiveTag}] 启用系统活动请求异常: ${errorMsg}`);
        return false;
    }
}
