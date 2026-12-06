import type { MatureAutoItem, MatureAutoResult } from "@shared/types";
import { fetchSubjectsByTags } from "./douban";
import { readStore, writeStore } from "./store";

/**
 * 成人空间「扩展片单」：不再靠手工写，而是按豆瓣的题材标签自动铺开。
 *
 * 一个分类对应一个豆瓣标签（情欲→情色、心理→惊悚、社会→社会、邪典→cult），
 * 每类取若干页按评分排序，一次大概几百条；条目的简介交给豆瓣的导演 / 主演信息，
 * 点卡片仍然按片名去本站 9 个片源搜播放地址。
 *
 * 结果缓存 12 小时；豆瓣对突发请求敏感，所以整轮串行跑（服务内部已带节流）。
 */

const STORE = "mature-auto-cache";
const TTL = 12 * 60 * 60 * 1000;
const PAGES = 5;
/** 两次请求之间歇一下：豆瓣连着抽十几次就会开始回空数组 */
const GAP = 2500;
const PAGE_SIZE = 20;

/**
 * 一个分类可以挂多个标签：
 * 「社会」这一类光靠「社会」标签量太少（还被其他类去重吃掉大半），
 * 再补一条「传记」，社会写实与人物传记基本是同一批片。
 * 豆瓣没有可用的 cult 标签（实测返回空），邪典用「恐怖」兜住。
 */
export const MATURE_TAGS: Array<{ key: string; tags: string[] }> = [
  // 豆瓣单个标签大约只给到 100 条上下（情色只有 60），量要靠多挂几个近义标签
  { key: "情欲", tags: ["情色", "同性"] },
  { key: "犯罪", tags: ["犯罪"] },
  { key: "心理", tags: ["惊悚", "悬疑"] },
  { key: "社会", tags: ["社会", "传记", "历史"] },
  // 豆瓣没有可用的 cult 标签（实测返回空），邪典用「恐怖」兜住
  { key: "邪典", tags: ["恐怖"] },
];
let memory: { at: number; result: MatureAutoResult } | null = null;
let loaded = false;
let building: Promise<MatureAutoResult> | null = null;

async function hydrate(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const saved = await readStore<{ at?: number; result?: MatureAutoResult }>(
    STORE,
    {},
  );
  if (saved.result) memory = { at: saved.at ?? 0, result: saved.result };
}

async function build(): Promise<MatureAutoResult> {
  // 上一次的结果先兜进来：豆瓣限流时这一轮可能只跑到一半，
  // 与旧数据取并集才不会「越刷新越少」
  const items: MatureAutoItem[] = [...(memory?.result.items ?? [])];
  const seen = new Set(items.map((item) => item.name));

  for (const { key, tags } of MATURE_TAGS) {
    for (const tag of tags) {
      for (let page = 0; page < PAGES; page += 1) {
        try {
          await new Promise((resolve) => setTimeout(resolve, GAP));
          let list = await fetchSubjectsByTags(
            [tag, "电影"],
            page * PAGE_SIZE,
            PAGE_SIZE,
          );
          if (!list.length) {
            // 空页多半是限流，缓一口气再试一次；还是空就换下一个标签
            await new Promise((resolve) => setTimeout(resolve, 4000));
            list = await fetchSubjectsByTags(
              [tag, "电影"],
              page * PAGE_SIZE,
              PAGE_SIZE,
            );
            if (!list.length) break;
          }
          for (const item of list) {
            // 同一部片可能同时挂「犯罪」和「cult」，只留第一次出现的那条
            if (!item.title || seen.has(item.title)) continue;
            seen.add(item.title);
            items.push({
              id: item.id,
              name: item.title,
              rate: item.rate,
              cover: item.cover,
              meta: item.meta,
              url: item.url ?? `https://movie.douban.com/subject/${item.id}/`,
              category: key,
            });
          }
        } catch {
          // 某一页失败就跳过，其余标签继续
        }
      }
    }
  }

  const result: MatureAutoResult = { updatedAt: Date.now(), items };
  memory = { at: Date.now(), result };
  writeStore(STORE, memory);
  return result;
}

export async function getMatureAuto(force = false): Promise<MatureAutoResult> {
  await hydrate();
  if (!force && memory && Date.now() - memory.at < TTL) return memory.result;
  if (building) return building;
  building = build().finally(() => {
    building = null;
  });
  return building;
}
