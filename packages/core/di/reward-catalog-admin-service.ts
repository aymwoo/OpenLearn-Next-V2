/**
 * 受管奖励目录写端口（积分商城 M2，B3 / G6）。
 *
 * 宿主商品（owner = null）与插件商品（owner = pluginId）都走这里。
 * 关键约束：**owner 由宿主注入，插件不可自报**。
 * - owner = null      宿主 / 管理员：可管理全目录；
 * - owner = <pluginId> 插件：只能创建自己名下的商品，只能改 / 上下架自己的商品。
 *
 * 归属字段 source_plugin_id 由本端口按 owner 强制写入，且 update 时忽略请求里的
 * sourcePluginId，防止「把别人的商品改到自己名下」。
 */
import type { CreateRewardInput, RewardItem } from './reward-catalog-service.js';
import { RewardCatalogService } from './reward-catalog-service.js';

export class RewardCatalogAdminService {
  constructor(private readonly catalog: RewardCatalogService) {}

  create(input: CreateRewardInput, owner: string | null = null): RewardItem {
    return this.catalog.create({ ...input, sourcePluginId: owner });
  }

  update(id: string, patch: Partial<CreateRewardInput>, owner: string | null = null): RewardItem | null {
    const item = this.catalog.getById(id);
    if (!item) return null;
    if (owner !== null && item.sourcePluginId !== owner) {
      throw new Error('无权修改非自有商品');
    }
    // 归属不可通过 update 变更：忽略调用方传入的 sourcePluginId。
    const { sourcePluginId: _ignored, ...rest } = patch;
    return this.catalog.update(id, rest);
  }

  setStatus(id: string, status: 'active' | 'inactive', owner: string | null = null): boolean {
    const item = this.catalog.getById(id);
    if (!item) return false;
    if (owner !== null && item.sourcePluginId !== owner) {
      throw new Error('无权操作非自有商品');
    }
    return this.catalog.setStatus(id, status);
  }
}
