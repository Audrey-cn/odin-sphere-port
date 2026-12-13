# 2026-12-13 原始日志索引

> 会话内的后台任务 stdout 原样归档（`call_*.log`）与诊断输出（`diag*.out`）。
> 文件名为 harness 的 call id，语义对应下表。重命名容易丢来源，故保留原名。

| 文件 | 对应工作 |
|---|---|
| `call_00_2vmjtzh39xewnldwbj0hr0fo-stdout.log` | 基线 `accept_playable` 首次（58/58 尾部） |
| `call_01_0wwattf36bz023b1t7iqumt3-stdout.log` | 修正后 `accept_playable` 复跑（58/58） |
| `call_00_x6vtx8q1we4vnauf8fbtlx39-stdout.log` | 首轮 fresh 失败：Gwen 1-2 进食断言 |
| `call_00_jitrzkmg2uati7hiwdifz2uy-stdout.log` | Gwen 单卷冒烟（农场 `no XP`） |
| `call_00_alejr9swu6zgq81j305hgdnb-stdout.log` | 单卷冒烟（农场误拒后） |
| `call_00_cfuqtpy0wnfegotsw9zqxd6d-stdout.log` | fresh 失败：Gwen 2-35 `itemRing` 超时 |
| `call_00_el382wifsqfaiew22f33jxv3-stdout.log` | 复现 Gwen 2-35 |
| `call_00_gqjrt3wq3nus8jpkwy915zc7-stdout.log` | node 35 农场诊断 |
| `call_00_g8ecgn354149tdfyscpfd94g-stdout.log` | node 46 frostben 首次 |
| `call_00_a9af5t3iszo2xtxun53ay10c-stdout.log` | node 46 富状态复现（LAND/EAT 诊断） |
| `call_00_un15pgdttz2e2k3tb7m5o7ba-stdout.log` | node 144 血量下限 |
| `call_00_e1ujaozicnp9ef4mphuagabd-stdout.log` | node 144 提前接敌 |
| `call_00_cxh2vx2dk6a6tljdea59zv7p-stdout.log` | node 144 预算/进度 |
| `call_00_bdrfl9jc9j2u7qj7w8ba70z3-stdout.log` | node 144 解耦进度基准 |
| `call_00_m8g50hizzo70mrwff10afmow-stdout.log` | node 145 盾/反击窗口 |
| `call_00_tm6inpfuc0xlee18rr2s82as-stdout.log` | node 145 KO 复位 |
| `call_00_g1skluw77zsyy4lce2i3iedt-stdout.log` | Cornelius 109 门口回避 |
| `call_00_grren3q7si1ykpi17lb1aadq-stdout.log` | Mercedes 39 竖井回避 |
| `call_00_hmig28n3gzziwwzhza30faf7-stdout.log` | Oswald 50 贴墙回避 |
| `call_00_vozhrfrb857l14dv4niyypzj-stdout.log` | `campaign.js` 语法错误现场 |
| `call_00_nt77lwv3drxl53xl07621tiv-stdout.log` | Oswald 181 接缝墙（修复前） |
| `call_00_0amo2q21v9t48va536heb7f9-stdout.log` | Oswald 181 接缝排除后通过 |
| `call_00_loe2m8lqjyayqum4dnlug73o-stdout.log` | Oswald 172 落穴 |
| `call_00_2db1uaa6gsf7m5dg4709ot9q-stdout.log` | node 172 容差修正复测 |
| `call_00_5jcm3dfllaje85zdz3za8lsa-stdout.log` | 终焉第 5 轮 + 片尾通过 |
| `call_00_jwl60bcva42owrjg0omgd7k2-stdout.log` | Cornelius 160 元素多波预算 |
| `call_00_5l98lcxcned0fgeijzku8224-stdout.log` | 最终续跑链：五卷+终焉 PASS story 204/30 |
| `call_00_eqcja55jbzufdjt4vvdojfpn-stdout.log` | 正式 fresh 失败：Cornelius 139 |
| `diag46.out` | node 46 攻击框/受击框采样 |
| `diagwall.out` | Area08_19 墙跳最大高度 465 |
| `diagfall.out` | Area58_29 落穴状态采样 |
| `diagcaul5.out` | cauldron 战 stall（reach 收缩） |
| `diagcaul5b.out` | cauldron 战成功（reach 修正后） |

其余 `call_*.log` 为后台服务/浏览器启动输出或前序链的中间日志，一并保留。
