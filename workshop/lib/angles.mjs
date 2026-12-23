// The angles behind every lidar point of every picture: the same numbers as Math.hypot, % and Math.atan2, in a fraction of
// the time. On an hour-long walk they run about ten billion times.

// Math.hypot(a, b), to the last bit
export function hyp(a, b) { a = Math.abs(a); b = Math.abs(b); const m = a > b ? a : b; if (m === 0) return 0; a /= m; b /= m; return Math.sqrt(a * a + b * b) * m; }
// ((a % 360) + 360) % 360, to the last bit
export function turn360(a) { if (a >= 0 && a < 360) { a += 360; return a < 720 ? a - 360 : 0; } return ((a % 360) + 360) % 360; }

// atan2 in degrees, right to about 1e-10. For a pixel number that is enough except on the edge between two pixels: see EDGE.
const N = 4096, A = new Float64Array(N + 2), B = new Float64Array(N + 2), C = new Float64Array(N + 2);
for (let i = 0; i < N + 2; i++) { const t = i / N, g = 1 / (1 + t * t); A[i] = Math.atan(t) * 180 / Math.PI; B[i] = g * 180 / Math.PI; C[i] = -t * g * g * 180 / Math.PI; }
export function near2(y, x) {
  const ay = y < 0 ? -y : y, ax = x < 0 ? -x : x, steep = ay > ax;
  const t = steep ? ax / ay : ax > 0 ? ay / ax : 0, i = (t * N + 0.5) | 0, h = t - i / N;
  let a = A[i] + h * (B[i] + h * C[i]);
  if (steep) a = 90 - a;
  if (x < 0) a = 180 - a;
  return y < 0 ? -a : a;
}
// closer than this to a whole pixel, the exact angle decides
export const EDGE = 1e-6;
