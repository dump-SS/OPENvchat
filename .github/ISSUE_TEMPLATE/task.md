---
name: 任务卡
about: 原子任务。预估 ≤2 小时、只碰 1–2 个文件、自包含。
title: 'T-000 '
labels: ['task']
---

## 目标

<!-- 一句话说清交付什么。不要写"优化一下"。 -->

## 依据

<!-- 指向具体小节，例如：技术设计 4.2「身体性映射」；白皮书 1.8 -->

## 契约

<!-- 函数签名 / 字段定义 / 输入输出类型。没有契约说明任务还没拆好。 -->

```ts
// 例：bodyTypoPolicy(state: BodyState): TypoPolicy
```

## 涉及文件

<!-- 这就是文件锁。两个 Issue 写同一文件 → 后认领的人等前一个合并。 -->

- `app/runtime/`（新建）

## 禁止改动

- `app/runtime/types.ts`
- `app/runtime/app.ts`
- `app/runtime/prompt.ts`
- `characters/`、`worlds/` 原文

## 验收命令

```
cd app && npx tsc --noEmit
cd app && npm test -- <关键字>
```

## 断言

<!-- 新增或修改哪条测试。对应技术设计的 A1–A14 编号。 -->

## 依赖

<!-- 前置任务 ID。没合并就不能开工。 -->

## 预估

<!-- ≤2h；超了就拆 -->

## 边界

<!-- 这次明确不做什么。防止 review 时被要求扩范围。 -->
