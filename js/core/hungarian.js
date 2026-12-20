/**
 * Hungarian / Kuhn–Munkres assignment for rectangular matrices.
 * Returns { assignment, cost } where assignment[i] is the column for row i (-1 if none).
 */
export function hungarian(costMatrix) {
  const rows = costMatrix.length;
  if (!rows) return { assignment: [], cost: 0 };
  const cols = costMatrix[0].length;
  if (!cols) return { assignment: new Array(rows).fill(-1), cost: 0 };

  // Solve the transposed problem when there are more rows than columns,
  // so the augmenting-path sweep always iterates over the smaller side.
  const transpose = rows > cols;
  const n = transpose ? cols : rows;
  const m = transpose ? rows : cols;
  const c = new Array(n);
  for (let i = 0; i < n; i++) {
    c[i] = new Array(m);
    for (let j = 0; j < m; j++) {
      c[i][j] = transpose ? costMatrix[j][i] : costMatrix[i][j];
    }
  }

  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1);
  const way = new Int32Array(m + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(Infinity);
    const used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = c[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }

  const assignmentT = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) {
    if (p[j] > 0) assignmentT[p[j] - 1] = j - 1;
  }

  let assignment;
  if (transpose) {
    assignment = new Array(rows).fill(-1);
    for (let j = 0; j < n; j++) {
      if (assignmentT[j] >= 0) assignment[assignmentT[j]] = j;
    }
  } else {
    assignment = assignmentT;
  }

  let total = 0;
  for (let i = 0; i < rows; i++) {
    if (assignment[i] >= 0) total += costMatrix[i][assignment[i]];
  }
  return { assignment, cost: total };
}

/** Brute-force optimum for small matrices (test helper). */
export function bruteForceAssignment(costMatrix) {
  const rows = costMatrix.length;
  if (!rows) return { assignment: [], cost: 0 };
  const cols = costMatrix[0].length;
  if (cols < rows) return { assignment: new Array(rows).fill(-1), cost: Infinity };
  let best = Infinity;
  let bestAssign = null;
  const used = new Uint8Array(cols);
  const current = new Array(rows);
  const walk = (i, sum) => {
    if (i === rows) {
      if (sum < best) {
        best = sum;
        bestAssign = [...current];
      }
      return;
    }
    for (let j = 0; j < cols; j++) {
      if (used[j]) continue;
      used[j] = 1;
      current[i] = j;
      walk(i + 1, sum + costMatrix[i][j]);
      used[j] = 0;
    }
  };
  walk(0, 0);
  return { assignment: bestAssign || [], cost: best };
}
