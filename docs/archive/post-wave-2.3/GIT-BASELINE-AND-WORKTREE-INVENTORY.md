# Git 基线与工作树快照

2026-12-16 18:16 +08 · 文档分支创建后、开始编制快照时（本树 1 项为正在生成的未跟踪文档目录，写入前为 0）。适用 [验证源码](WAVE-2.3-CLOSEOUT.md)。读取工作树、引用、远端 heads 与提交图，不刷新跟踪引用。工作树名取管理目录简称，主检出为 Orbit，独立补救目录为 remediation。未提交数按 git status --porcelain 的条目计，不含忽略项。

|工作树|分支或 detached|HEAD|Tree|未提交|
|---|---|---|---|---:|
|Orbit|codex/linux-test-infrastructure|8d1184e31b63d42f2f20b88c8d7c910ebbe19248|70b739024d2aa7af7b896dccc7398f59f1b811ec|0|
|android-reminder-retention|codex/android-reminder-retention|b3cec94b5aacedc8c66f09dde8d2496f6f76aaf6|f0be46a55e39209293ef9eec053a6910c2d8fc27|0|
|orbit-technical-a.Vq6V9oGY|detached|bf9cda61104a5d657e3a740b8bb00c204d865904|b03c47ec6c84868a147e6d1fc428fff570616a31|0|
|post-wave2-3|docs/post-wave2-3-closeout-preflight|e3b55df15fba2d1bf3da06b6951e6409c3d7257c|7314800b4bbaf692bef13c3bf0157c2a15b8352c|1|
|production-gemini-proxy-fix|codex/production-gemini-proxy-fix|0be6760610721523422bb19e0d2eabb5f637cddb|f65e7c94fa67712832712ce8d9df1baf4cda2706|0|
|wave0-1-verification|detached|52f50d319a663c5deae17244fb268c7cc7ec3e0a|edcf297bb925e906608acfe9189a35d4ea74e37a|0|
|wave0-2-verification|detached|963783b2f8447a5ffef0650d091727183c5a0765|7c2b33e2f354a49be5d196f9257e44eabfd35183|0|
|wave1-tool-origin-prototype|codex/wave1-tool-origin-prototype|a40419533b9336234376b58250b1822ec87ef29d|a05a6af224c53ccbe1c89bcb5d2f279499117cc6|0|
|wave2-3-r1-ci-2|codex/wave2-3-r1-ci-scope-fix|e3b55df15fba2d1bf3da06b6951e6409c3d7257c|7314800b4bbaf692bef13c3bf0157c2a15b8352c|0|
|wave2-3-r1|codex/wave2-3-transition-identity-fix|999c61ee3133c38d3fb8bad673f6e07b5058e07c|d0f5e5f273ad97a8fa81bbed70d010d8a84f909b|0|
|wave2-3|codex/wave2-3|5fdef3dd1edb0633d5226318cdab592a233bfe2b|f7cc0df2b9806933c513ffe500ac3cc74fbb703f|0|
|wave2-consolidation|codex/wave2-consolidation|f8e99293e09cb5900c94c3a79fd4632d164b35e5|4fb0a3574cc21ce635d1503397ec6aaf31838b2e|0|
|wave3-0-sqlite-experiment|codex/wave3-0-sqlite-experiment|085ec6b0523a0138bf0de003cbf1491ef431bf45|b70aa30ad2c77fb57c0c3c0bac0a3aad9dca837d|0|
|remediation|detached|8de109091d73679ab25ff6beb8312629512b9558|200758a96dafc26fc51f2fcad13e246e0afa7d17|38|
|Orbit-gemini-proxy|codex/gemini-production-proxy|555d833f4b79abd6d85d9d60f0004a2118a100a4|e69970b46e0e572c9d9a2a328b3603cc43d3b867|0|

## 提交差集

左数为该引用独有提交，右数为对照独有提交。0/N 表示该引用是对照的祖先。按提交对象统计，补丁等效性另议。文档分支本表记录起点，提交后仅增加文档。origin/HEAD 指向 origin/main。公开仓库实际三个 heads 与跟踪值相符。

|引用|HEAD|相对 main|相对验证源|与验证源共同祖先|
|---|---|---|---|---|
|codex/android-reminder-retention|b3cec94b5aacedc8c66f09dde8d2496f6f76aaf6|21/0|1/25|2c9ea9c1c5|
|codex/gemini-production-proxy|555d833f4b79abd6d85d9d60f0004a2118a100a4|1/50|1/95|553dcc4d9c|
|codex/linux-test-infrastructure|8d1184e31b63d42f2f20b88c8d7c910ebbe19248|24/0|2/23|8aa97efdf6|
|codex/mantine-ui-showcase|9579934adc47e0b1141bfd529f0b8ec519822947|1/49|1/94|6dfab93fc6|
|codex/orbit-design-system-refactor|da62c1f04d54fbe9428d438e10f89670a7275ee4|0/5|0/50|da62c1f04d|
|codex/production-gemini-proxy-fix|0be6760610721523422bb19e0d2eabb5f637cddb|1/18|1/63|2c40aa36a0|
|codex/settings-ui-foundation|bf9cda61104a5d657e3a740b8bb00c204d865904|0/0|0/45|bf9cda6110|
|codex/wave0-1-test-discovery|a08c0658404c2ba3b787493437f59c9226cfdfee|2/0|0/43|a08c065840|
|codex/wave0-2-orphans-and-visual-preflight|09557ee0ba8820bdbfd8a681c0f1d96ce7e92c14|4/0|0/41|09557ee0ba|
|codex/wave1-consolidation|8aa97efdf670bfe7a8c687ec6f2c816c5d0a1641|22/0|0/23|8aa97efdf6|
|codex/wave1-tool-origin-prototype|a40419533b9336234376b58250b1822ec87ef29d|18/0|1/28|3fe31012e6|
|codex/wave2-3|5fdef3dd1edb0633d5226318cdab592a233bfe2b|42/0|0/3|5fdef3dd1e|
|codex/wave2-3-r1-ci-scope-fix|e3b55df15fba2d1bf3da06b6951e6409c3d7257c|45/0|0/0|e3b55df15f|
|codex/wave2-3-transition-identity-fix|999c61ee3133c38d3fb8bad673f6e07b5058e07c|44/0|0/1|999c61ee31|
|codex/wave2-consolidation|f8e99293e09cb5900c94c3a79fd4632d164b35e5|40/0|0/5|f8e99293e0|
|codex/wave3-0-sqlite-experiment|085ec6b0523a0138bf0de003cbf1491ef431bf45|7/0|3/41|09557ee0ba|
|docs/post-wave2-3-closeout-preflight|e3b55df15fba2d1bf3da06b6951e6409c3d7257c|45/0|0/0|e3b55df15f|
|main|bf9cda61104a5d657e3a740b8bb00c204d865904|0/0|0/45|bf9cda6110|
|origin/codex/orbit-design-system-refactor|da62c1f04d54fbe9428d438e10f89670a7275ee4|0/5|0/50|da62c1f04d|
|origin/codex/settings-ui-foundation|bf9cda61104a5d657e3a740b8bb00c204d865904|0/0|0/45|bf9cda6110|
|origin/main|bf9cda61104a5d657e3a740b8bb00c204d865904|0/0|0/45|bf9cda6110|

main 与验证源相差 45 提交。主检出独有 fb8a939、8d1184e，验证源独有 23 个提交。两条测试基础设施补丁在新谱系的对应行为须逐条比较，不能直接覆盖。未合并清单可用 git log --oneline main..引用名 重建，历史审计 remediation 的 38 项保持原位，另一个技术审计树干净。建议新任务获批后由 e3b55df 建分支，文档分支单独审阅，main 对齐另批。

## 私有验收仓库

T1mothyS/Orbit-linux-acceptance 全部 heads。工作流头不作源码起点。最后一轮已用本地 private.git 核实唯一父为验证源，其余按归档 remote-wrapper.json 对照唯一父。最早分支另查 step8-1 的私仓历史克隆，源码 2e87ffd → 765da05 → 8368a66 → 85a946a，包含三次工作流提交。

|私有分支|提交|唯一父|
|---|---|---|
|ci/2.1-linux-acceptance|85a946a770c97746c07099a6fdd45def92cbda42|8368a66e99c3a61ecb8a08477d058dc636e4ea85|
|ci/wave2-1-final-3503030|94fec72d50b0405491c12b7b10baffccfbf05dcf|3503030720dd93e882b23820633347115a699e01|
|ci/wave2-1-final-f1-26bedff|744e8c3bea58048a42a3799b7eed6eccab119ab0|26bedff2a25821f290e98275900ae060372e925a|
|ci/wave2-1-final-r3-6d4371f|fd311866a71a6e8f8fb0981608969fab6cabb81b|6d4371fa46c204bce504e9e38dd87fa0737f0708|
|ci/wave2-2-final-5a424b5|661e1e974fb1ae7a80f928a22672dde2057fb648|5a424b52d24b9182fb1f52d4cd3020593e9e8761|
|ci/wave2-2-final-f1-f8e9929|72a31af3ce22206e878eb4021d199ab44bd51e7f|f8e99293e09cb5900c94c3a79fd4632d164b35e5|
|ci/wave2-3-final-5fdef3d|efbd22bbe44516e59ee3cb93b693d65d11775531|5fdef3dd1edb0633d5226318cdab592a233bfe2b|
|ci/wave2-3-r1-ci-2-final-e3b55df|4063700bdedb9aa9d0a322f3bbe5aedda434d17b|e3b55df15fba2d1bf3da06b6951e6409c3d7257c|
|ci/wave2-3-r1-final-999c61e|2f10525c60ee4b4b0127e2304e53260f7340cb95|999c61ee3133c38d3fb8bad673f6e07b5058e07c|
