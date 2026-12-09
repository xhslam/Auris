"use strict";

// Verified original Windows measurements; retain each round (including the port-conflict run)
// even after Actions artifact expiry. Never use these different-run figures in the current gate.
module.exports = { method: "host locator.waitFor(visible) and host-observed view transition",
  columns: ["round", "files", "label", "conflict", "pass", "visibleMs", "reviewPaintedMs", "interactiveMs"],
  runs: [
  { run: 48191693788, artifact: 16232159907, artifactSha256: "d1df4cad316829b0fc5b6930ac1c9f85f71878d93c10c03e82ca3aa7474a5c47", candidateSha: "9f331f74943a6cac4c003816535fe8e41a0efaad", rows: [
    [1, 10, "v1.0.51", false, true, 3748, 4321, 4888],
    [1, 10, "v1.0.52", false, true, 3635, 4156, 4396],
    [1, 10, "candidate", false, true, 4073, 5894, 6000],
    [1, 10000, "v1.0.51", false, true, 6143, 7018, 7099],
    [1, 10000, "v1.0.52", false, true, 3293, 3753, 3864],
    [1, 10000, "candidate", false, true, 3102, 3595, 3695],
    [2, 10000, "v1.0.52", false, true, 3370, 3863, 3955],
    [2, 10000, "candidate", false, true, 3198, 3685, 3854],
    [2, 10000, "v1.0.51", false, true, 9889, 11230, 11517],
    [2, 10, "v1.0.52", false, true, 4102, 4273, 5388],
    [2, 10, "candidate", false, true, 7517, 8527, 8586],
    [2, 10, "v1.0.51", false, true, 3248, 3736, 3838],
    [3, 10, "candidate", false, true, 3134, 3617, 3730],
    [3, 10, "v1.0.51", false, true, 3188, 3668, 3794],
    [3, 10, "v1.0.52", false, true, 3250, 3715, 3843],
    [3, 10000, "candidate", false, true, 3143, 3597, 3695],
    [3, 10000, "v1.0.51", false, true, 3258, 3747, 3867],
    [3, 10000, "v1.0.52", false, true, 3284, 3748, 3860],
    [0, 10, "candidate", true, true, 3061, 3214, 3903]
  ] },
  { run: 48196332414, artifact: 16233524195, artifactSha256: "50346715179f47e85d1eb2589848ee8c3a5af74c93f45ab4abc03d6b625ea11c", candidateSha: "704eb933e7c35d89ebdd0cf5964c761e0e85f417", rows: [
    [1, 10, "v1.0.51", false, true, 2795, 2906, 3044],
    [1, 10, "v1.0.52", false, true, 2491, 2538, 2610],
    [1, 10, "candidate", false, true, 2224, 2788, 2845],
    [1, 10000, "v1.0.51", false, true, 2382, 2525, 2644],
    [1, 10000, "v1.0.52", false, true, 2392, 2437, 2498],
    [1, 10000, "candidate", false, true, 2192, 2803, 2877],
    [2, 10000, "v1.0.52", false, true, 2308, 2414, 2474],
    [2, 10000, "candidate", false, true, 2242, 2760, 2839],
    [2, 10000, "v1.0.51", false, true, 2756, 4202, 4288],
    [2, 10, "v1.0.52", false, true, 2701, 2796, 2866],
    [2, 10, "candidate", false, true, 2023, 2657, 2743],
    [2, 10, "v1.0.51", false, true, 2214, 2312, 2393],
    [3, 10, "candidate", false, true, 2101, 2612, 2667],
    [3, 10, "v1.0.51", false, true, 2205, 2307, 2375],
    [3, 10, "v1.0.52", false, true, 2164, 2291, 2349],
    [3, 10000, "candidate", false, true, 2018, 2664, 2752],
    [3, 10000, "v1.0.51", false, true, 2189, 2276, 2470],
    [3, 10000, "v1.0.52", false, true, 2298, 2458, 2524],
    [0, 10, "candidate", true, true, 2084, 2749, 2792]
  ] }
  ] };
