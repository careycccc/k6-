import { sleep, check } from 'k6';
import { logger } from '../../../../libs/utils/logger.js';
import { sendRequest } from '../../common/request.js';
import { createImageUploader, handleImageUpload, getErrorMessage } from '../../uploadFile/uploadFactory.js';
import { handleMultipleConfigs, ConfigType } from '../common/activityConfigHandler.js';

export const createChampionTag = 'createChampion';

// 锦标赛指定游戏类型：ARLottery 厂商的 WinGo_30S（gameCategory=3 指定单一游戏）
const CHAMPION_GAME = {
    gameCategory: 3,
    vendorCode: "ARLottery",
    gameCode: "WinGo_30S"
};

// 在模块顶层创建图片上传器
const uploadChampionImage = createImageUploader('../../uploadFile/img/champion/1.png', createChampionTag);

/**
 * 创建锦标赛活动
 * @param {*} data 
 * @returns {Object} 创建结果
 * 
 * 返回格式说明：
 * - success: true  表示活动创建成功
 * - success: false 表示跳过该活动，不进行创建
 */
export function createChampion(data) {
    logger.info(`[${createChampionTag}] 开始创建锦标赛活动`);

    try {
        const token = data.token;

        if (!token) {
            logger.error(`[${createChampionTag}] Token 不存在，无法创建锦标赛活动`);
            return {
                success: false,
                tag: createChampionTag,
                message: 'Token 不存在，跳过锦标赛活动创建'
            };
        }

        // 检查并配置锦标赛设置
        const settingResult = checkAndConfigureChampionSettings(data);
        if (!settingResult.success) {
            return {
                success: false,
                tag: createChampionTag,
                message: `配置锦标赛设置失败: ${settingResult.message}`
            };
        }

        // 处理图片上传
        const imageResult = handleImageUpload(data, 'championImagePath', uploadChampionImage, createChampionTag);

        if (!imageResult.success) {
            return {
                success: false,
                tag: createChampionTag,
                message: `图片上传失败: ${imageResult.error}，跳过锦标赛活动创建`
            };
        }

        const imagePath = imageResult.imagePath;

        // 使用指定游戏（ARLottery - WinGo_30S）创建锦标赛活动
        logger.info(`[${createChampionTag}] 使用游戏 vendorCode=${CHAMPION_GAME.vendorCode} gameCode=${CHAMPION_GAME.gameCode} 创建锦标赛`);

        const createResult = createChampionActivity(data, imagePath);

        if (createResult.success) {
            logger.info(`[${createChampionTag}] 锦标赛活动创建成功，游戏: ${CHAMPION_GAME.vendorCode}/${CHAMPION_GAME.gameCode}`);

            // 等待0.5秒
            sleep(0.5);

            return {
                success: true,
                tag: createChampionTag,
                message: `锦标赛活动创建成功，游戏: ${CHAMPION_GAME.vendorCode}/${CHAMPION_GAME.gameCode}`,
                vendorCode: CHAMPION_GAME.vendorCode,
                gameCode: CHAMPION_GAME.gameCode
            };
        }

        if (createResult.errorCode === 6026) {
            // 错误码 6026：该游戏已有进行中的活动
            logger.error(`[${createChampionTag}] 游戏 ${CHAMPION_GAME.vendorCode}/${CHAMPION_GAME.gameCode} 已有活动: ${createResult.message}`);
            return {
                success: false,
                tag: createChampionTag,
                message: `游戏 ${CHAMPION_GAME.vendorCode}/${CHAMPION_GAME.gameCode} 已有活动: ${createResult.message}`
            };
        }

        // 其他错误，直接返回失败
        logger.error(`[${createChampionTag}] 创建失败: ${createResult.message}`);
        return {
            success: false,
            tag: createChampionTag,
            message: createResult.message
        };

    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createChampionTag}] 创建锦标赛活动时发生错误: ${errorMsg}`);
        return {
            success: false,
            tag: createChampionTag,
            message: `创建锦标赛活动失败: ${errorMsg}`
        };
    }
}

/**
 * 检查并配置锦标赛设置
 * @param {*} data
 * @returns {Object} 配置结果 { success, message }
 */
function checkAndConfigureChampionSettings(data) {
    const token = data.token;
    const getSettingApi = '/api/Champion/GetChampionSetting';
    const updateSettingApi = '/api/Champion/UpdateChampionSetting';

    try {
        // 1. 获取当前配置
        logger.info(`[${createChampionTag}] 获取锦标赛配置`);
        const settingsResult = sendRequest({}, getSettingApi, createChampionTag, false, token, true);

        logger.info(`[${createChampionTag}] 配置响应: ${JSON.stringify(settingsResult)}`);

        // 检查响应是否有效
        if (!settingsResult) {
            logger.error(`[${createChampionTag}] 获取配置失败: 响应为空`);
            return {
                success: false,
                message: '获取配置失败: 响应为空'
            };
        }

        // 判断响应格式：如果有 msgCode 字段，说明是标准响应格式
        let settings;
        if (settingsResult.msgCode !== undefined) {
            // 标准响应格式
            if (settingsResult.msgCode !== 0) {
                logger.error(`[${createChampionTag}] 获取配置失败: msgCode=${settingsResult.msgCode}, msg=${settingsResult.msg}`);
                return {
                    success: false,
                    message: `获取配置失败: ${settingsResult.msg || '未知错误'}`
                };
            }
            settings = settingsResult.data;
        } else {
            // 直接返回配置对象
            settings = settingsResult;
        }

        if (!settings) {
            logger.error(`[${createChampionTag}] 配置数据为空`);
            return {
                success: false,
                message: '配置数据为空'
            };
        }

        logger.info(`[${createChampionTag}] 配置数据: ${JSON.stringify(settings)}`);

        // 2. 使用统一配置处理器处理所有配置
        const configRules = [
            { settingKey: 'IsOpenChampion', configType: ConfigType.SWITCH },
            { settingKey: 'ChampionCodingMultiple', configType: ConfigType.NUMBER }
        ];

        const result = handleMultipleConfigs({
            token,
            settings,
            configRules,
            updateApi: updateSettingApi,
            tag: createChampionTag,
            forceTenant: true
        });

        return result;

    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createChampionTag}] 配置锦标赛设置时发生错误: ${errorMsg}`);
        return {
            success: false,
            message: `配置失败: ${errorMsg}`
        };
    }
}

/**
 * 创建锦标赛活动
 * @param {*} data
 * @param {string} imagePath 图片路径
 * @returns {Object} 创建结果 { success, errorCode, message }
 */
function createChampionActivity(data, imagePath) {
    const token = data.token;
    const api = '/api/Champion/Add';

    // 获取当前时间和未来时间
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const dayAfterTomorrow = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000); // 明天后4天（即今天+5天）

    // 格式化日期为 "YYYY-MM-DD HH:mm:ss"
    const formatDate = (date) => {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day} 00:00:00`;
    };

    // 构建锦标赛活动的payload
    const payload = {
        "image": imagePath,
        "id": 0,
        "gameCategory": CHAMPION_GAME.gameCategory,
        "vendorCode": CHAMPION_GAME.vendorCode,
        "gameCode": CHAMPION_GAME.gameCode,
        "betAmount": 1000,
        "rechargeAmount": 100,
        "bindWallet": 1,
        "taskCycle": 1,
        "startDate": formatDate(tomorrow),
        "endDate": formatDate(dayAfterTomorrow),
        "championDetaileds": [
            { "id": 0, "minRanking": 1, "maxRanking": 1, "awardAmount": 801 },
            { "id": 0, "minRanking": 2, "maxRanking": 2, "awardAmount": 601 },
            { "id": 0, "minRanking": 3, "maxRanking": 3, "awardAmount": 450 },
            { "id": 0, "minRanking": 4, "maxRanking": 4, "awardAmount": 350 },
            { "id": 0, "minRanking": 5, "maxRanking": 5, "awardAmount": 280 },
            { "id": 0, "minRanking": 6, "maxRanking": 6, "awardAmount": 220 },
            { "id": 0, "minRanking": 7, "maxRanking": 7, "awardAmount": 180 },
            { "id": 0, "minRanking": 8, "maxRanking": 8, "awardAmount": 150 },
            { "id": 0, "minRanking": 9, "maxRanking": 9, "awardAmount": 130 },
            { "id": 0, "minRanking": 10, "maxRanking": 10, "awardAmount": 110 },
            { "id": 0, "minRanking": 11, "maxRanking": 20, "awardAmount": 70 },
            { "id": 0, "minRanking": 21, "maxRanking": 30, "awardAmount": 60 },
            { "id": 0, "minRanking": 31, "maxRanking": 50, "awardAmount": 100 },
            { "id": 0, "minRanking": 51, "maxRanking": 100, "awardAmount": 200 },
            { "id": 0, "minRanking": 101, "maxRanking": 300, "awardAmount": 600 },
            { "id": 0, "minRanking": 301, "maxRanking": 500, "awardAmount": 400 },
            { "id": 0, "minRanking": 501, "maxRanking": 1000, "awardAmount": 500 }
        ]
    };

    try {
        const result = sendRequest(payload, api, createChampionTag, false, token, true);

        // 基础健康检查：只确认请求本身走完了完整链路(非网络异常/响应解析失败)，
        // 不评判具体业务结果——msgCode=6026(已有活动)是预期内的正常跳过分支，
        // 不算失败，这里不做"必须=0才通过"这种会产生假阳性噪音的判定。
        check(result, {
            '[createChampion] /api/Champion/Add 请求收到有效响应(非网络异常)': (r) => !!r && r.msgCode !== undefined,
        });

        // 检查返回结果 - sendRequest 返回的是完整响应体，使用 msgCode
        if (result && result.msgCode === 0) {
            return { success: true };
        } else if (result && result.msgCode === 6026) {
            // 错误码 6026：供应商已有活动
            return {
                success: false,
                errorCode: 6026,
                message: result.msg || 'Vendor already has activity'
            };
        } else {
            return {
                success: false,
                errorCode: result?.msgCode,
                message: result?.msg || '创建失败'
            };
        }
    } catch (error) {
        const errorMsg = getErrorMessage(error);
        logger.error(`[${createChampionTag}] 创建锦标赛活动请求异常: ${errorMsg}`);
        return {
            success: false,
            message: `请求异常: ${errorMsg}`
        };
    }
}
