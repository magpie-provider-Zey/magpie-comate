# 计费核对证据（2026-12-18）

对三条 DeepSeek raw 行做真机请求，读 `GET https://comate.baidu.com/api/user/agent/balance`
（`giftPoints.usedPoints` / `availablePoints`）前后差值。凭据只在探针进程内使用，未输出。

## 第一组：短 prompt「只回复两个字：收到」（每条 2 次）

| 模型（标称倍率） | run | inputTokens | cachedInputTokens | outputTokens | usedPoints 增量 |
|---|---|---|---|---|---|
| deepseek-v4-flash（0.3x） | 1 | 1926 | 10240 | 1 | 1.06 |
| deepseek-v4-flash（0.3x） | 2 | 6 | 12160 | 1 | 0.13 |
| deepseek-v4-pro（1x） | 1 | 6 | 12160 | 1 | 0.13 |
| deepseek-v4-pro（1x） | 2 | 6 | 12160 | 1 | 0.13 |
| deepseek-v4.1-flash（0.3x） | 1 | 6 | 12160 | 1 | 0.13 |
| deepseek-v4.1-flash（0.3x） | 2 | 6 | 12160 | 1 | 0.12 |

（第一组第 1 次 v4-flash 的 inputTokens 1926 是首次未命中缓存，不能与后 5 次直接比。）

## 第二组：同一段约 3.5 KB 中文材料（每条 1 次）

| 模型（标称倍率） | inputTokens | cachedInputTokens | outputTokens | usedPoints 增量 |
|---|---|---|---|---|
| deepseek-v4-flash（0.3x） | 4341 | 10240 | 1 | 2.28 |
| deepseek-v4-pro（1x） | 117 | 14464 | 1 | 0.21 |
| deepseek-v4.1-flash（0.3x） | 117 | 14464 | 1 | 0.20 |

（v4-pro 与 v4.1-flash 的 token 完全相同而扣费 0.21 vs 0.20；v4-flash 那次 uncached token 多，按 token 线性对得上。）

## 第三组：每条不同的随机长串（约 3.6 KB，避免缓存；每条 1 次）

| 模型（标称倍率） | inputTokens | cachedInputTokens | outputTokens | usedPoints 增量 |
|---|---|---|---|---|
| deepseek-v4-flash（0.3x） | 2247 | 12032 | 2 | 1.25 |
| deepseek-v4-pro（1x） | 2209 | 12032 | 2 | 1.23 |
| deepseek-v4.1-flash（0.3x） | 2220 | 12032 | 2 | 1.24 |

## 结论

- 三条同底模行的扣费只跟 token 数走：token 相近时扣费都在 1.23–1.25 分（短 prompt 都在 0.12–0.13 分）。
- 标称 1x 的 `deepseek-v4-pro` 并没有比标称 0.3x 的两条多扣；0.3x / 1x 倍率未体现在实际扣费上。
- 保留标签最低的 `deepseek-v4.1-flash-1214` 公开，`deepseek-v4-flash` 与 `deepseek-v4-pro` 隐藏。
