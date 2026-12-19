"""Nonlinear / complexity features for vibration windows.

Methodology transfer: the Parkinson's screening pipeline characterizes a signal
with nonlinear dynamical-complexity measures (jitter/shimmer for perturbation,
RPDE/DFA/entropy for complexity). Those same measures are standard in machine
fault diagnosis from vibration. Here we apply them to the three accelerometer
channels (accel_x/y/z) over a 60-sample window, producing a 6-feature complexity
block per channel (18 total) that the fault classifier can exploit.

Features per channel:
  - sample_entropy       (SampEn, m=2, r=0.2*std)  signal regularity/complexity
  - approximate_entropy  (ApEn, m=2, r=0.2*std)    forecast irregularity
  - dfa_alpha            (Detrended Fluctuation Analysis)  fractal scaling exponent
  - hurst                (R/S estimate)             long-range correlation
  - permutation_entropy  (order 3, normalized)      ordinal-pattern complexity
  - spectral_entropy     (normalized FFT band entropy)  spectral flatness/complexity

All features are guarded for constant/degenerate windows (return neutral 0.0 or
0.5) so they stay finite and the scaler/ONNX model never sees NaN/Inf.
"""
from __future__ import annotations

import itertools
import math

import numpy as np

# Permutation order for permutation entropy (3 -> 6 orderings, cheap).
_PERM_ORDER = 3
_PERMS = tuple(itertools.permutations(range(_PERM_ORDER)))
_PERM_INDEX = {p: i for i, p in enumerate(_PERMS)}
_LOG_FACTORIAL = math.log(math.factorial(_PERM_ORDER))


def _template_counts(x: np.ndarray, m: int, r: float) -> np.ndarray:
    """Per-template count of neighbours within Chebyshev radius r (self excluded)."""
    n = len(x) - m + 1
    if n < 2:
        return np.array([], dtype=float)
    # Embed: (n, m)
    idx = np.arange(n)[:, None] + np.arange(m)[None, :]
    xm = x[idx]
    # Pairwise Chebyshev distance via broadcasting: (n, n, m) -> max over m
    d = np.max(np.abs(xm[:, None, :] - xm[None, :, :]), axis=2)
    counts = np.sum(d <= r, axis=1) - 1  # exclude self-match
    return counts.astype(float)


def _entropy_counts(x: np.ndarray, r: float, m: int = 2):
    """Return (count_m_excl, count_mp1_excl) for template lengths m and m+1.

    SampEn and ApEn both need the same Chebyshev distance matrices; they differ
    only in whether self-matches are included (ApEn includes, SampEn excludes).
    Computing the matrices once and deriving both halves the work.
    """
    n = len(x)
    # counts for m (length n-m+1) and m+1 (length n-m), self excluded
    def _counts(mlen: int) -> np.ndarray:
        length = n - mlen + 1
        if length < 2:
            return np.array([], dtype=float)
        idx = np.arange(length)[:, None] + np.arange(mlen)[None, :]
        xm = x[idx]
        d = np.max(np.abs(xm[:, None, :] - xm[None, :, :]), axis=2)
        return np.sum(d <= r, axis=1).astype(float) - 1.0  # exclude self

    return _counts(m), _counts(m + 1)


def _sampen_from_counts(c_m: np.ndarray, c_m1: np.ndarray) -> float:
    b = float(np.sum(c_m))
    a = float(np.sum(c_m1))
    if b <= 0 or a <= 0:
        return 0.0
    value = -np.log(a / b)
    return float(value) if math.isfinite(value) else 0.0


def _apen_from_counts(c_m: np.ndarray, c_m1: np.ndarray, n: int, m: int = 2) -> float:
    # ApEn includes self-matches: count_incl = count_excl + 1
    c_m_i = c_m + 1.0
    c_m1_i = c_m1 + 1.0
    length_m = n - m + 1
    length_mp1 = n - m
    if len(c_m_i) < 2 or len(c_m1_i) < 2:
        return 0.0
    phi_m = float(np.mean(np.log(np.maximum(c_m_i / (length_m - 1), 1e-12))))
    phi_mp1 = float(np.mean(np.log(np.maximum(c_m1_i / (length_mp1 - 1), 1e-12))))
    return abs(phi_m - phi_mp1)


def sample_entropy(x: np.ndarray, m: int = 2, r_factor: float = 0.2) -> float:
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < m + 3:
        return 0.0
    std = float(np.std(x))
    if std <= 1e-12:
        return 0.0
    c_m, c_m1 = _entropy_counts(x, r_factor * std, m)
    return _sampen_from_counts(c_m, c_m1)


def approximate_entropy(x: np.ndarray, m: int = 2, r_factor: float = 0.2) -> float:
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < m + 2:
        return 0.0
    std = float(np.std(x))
    if std <= 1e-12:
        return 0.0
    c_m, c_m1 = _entropy_counts(x, r_factor * std, m)
    return _apen_from_counts(c_m, c_m1, n, m)


def _loglog_slope(x: np.ndarray, y: np.ndarray) -> float:
    """Closed-form slope of log(y) vs log(x) (replaces polyfit/lstsq overhead)."""
    lx = np.log(x)
    ly = np.log(y)
    lx_c = lx - lx.mean()
    denom = float(np.sum(lx_c * lx_c))
    if denom <= 0:
        return 0.0
    return float(np.sum(lx_c * (ly - ly.mean())) / denom)


def dfa_alpha(x: np.ndarray, order: int = 1) -> float:
    """Detrended Fluctuation Analysis scaling exponent (fractal / long-range order).

    Vectorized linear detrend (order=1, the standard DFA form). 0.5 = uncorrelated,
    ~1 = 1/f noise. Returns 0.0 for degenerate/too-short signals.
    """
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < 32:
        return 0.0
    y = np.cumsum(x - np.mean(x))
    scales = [2 ** k for k in range(2, int(np.log2(max(n // 2, 4))) + 1)]
    scales = [s for s in scales if 4 <= s <= n // 4]
    if len(scales) < 2:
        return 0.0
    fluctuation = []
    for s in scales:
        nseg = n // s
        if nseg < 2:
            continue
        segments = y[: nseg * s].reshape(nseg, s)
        t = np.arange(s, dtype=np.float64)
        tc = t - t.mean()
        denom = float(np.sum(tc * tc))
        if denom <= 0:
            continue
        # Vectorized linear detrend across all segments at once.
        seg_mean = segments.mean(axis=1, keepdims=True)
        xc = segments - seg_mean
        slope = (xc @ tc) / denom  # (nseg,)
        trend = seg_mean + slope[:, None] * tc[None, :]
        resid = segments - trend
        fluctuation.append(float(np.sqrt(np.mean(resid ** 2))))
    fluctuation_arr = np.asarray(fluctuation, dtype=np.float64)
    if len(fluctuation_arr) < 2:
        return 0.0
    scales_used = np.asarray(scales[: len(fluctuation_arr)], dtype=np.float64)
    valid = np.isfinite(fluctuation_arr) & (fluctuation_arr > 0)
    if valid.sum() < 2:
        return 0.0
    return _loglog_slope(scales_used[valid], fluctuation_arr[valid])


def hurst_exponent(x: np.ndarray) -> float:
    """R/S rescaled-range Hurst estimate (0.5 random, >0.5 persistent, <0.5 anti-persistent).

    Vectorized across segments per scale. Returns 0.5 for degenerate/too-short input.
    """
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < 32:
        return 0.5
    max_lag = n // 2
    lags = [2 ** k for k in range(1, int(np.floor(np.log2(max_lag))) + 1)]
    rs_values = []
    for lag in lags:
        if lag < 4 or lag > max_lag:
            continue
        nseg = n // lag
        if nseg < 2:
            continue
        segments = x[: nseg * lag].reshape(nseg, lag)
        centered = segments - segments.mean(axis=1, keepdims=True)
        cumulative = np.cumsum(centered, axis=1)
        rng = cumulative.max(axis=1) - cumulative.min(axis=1)
        std = segments.std(axis=1)
        valid = std > 1e-12
        if valid.any():
            rs_values.append(float(np.mean(rng[valid] / std[valid])))
    if len(rs_values) < 2:
        return 0.5
    scales = np.asarray([lags[i] for i in range(len(rs_values))], dtype=np.float64)
    return _loglog_slope(scales, np.asarray(rs_values, dtype=np.float64))


def permutation_entropy(x: np.ndarray, order: int = _PERM_ORDER) -> float:
    """Normalized permutation entropy (0 = rigid, 1 = maximally complex).

    Vectorized: all sliding windows are ranked at once and mapped to a permutation
    index via a precomputed base-`order` code lookup (no per-window Python loop).
    """
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < order + 1:
        return 0.0
    std = float(np.std(x))
    xn = (x - np.mean(x)) / std if std > 1e-12 else x - np.mean(x)
    # All sliding windows at once: (W, order)
    wlen = n - order + 1
    idx = np.arange(wlen)[:, None] + np.arange(order)[None, :]
    windows = xn[idx]
    # Rank of each element within its window -> canonical permutation pattern.
    ranks = np.argsort(np.argsort(windows, axis=1), axis=1)  # (W, order)
    # Encode each rank row as a base-`order` integer and map to a permutation index.
    base = order
    code = np.zeros(wlen, dtype=np.int64)
    for j in range(order):
        code = code * base + ranks[:, j]
    # code range 0..base**order - 1; map the codes that correspond to permutations.
    code_to_idx = np.zeros(base ** order, dtype=np.int64)
    for i, p in enumerate(_PERMS):
        c = 0
        for v in p:
            c = c * base + v
        code_to_idx[c] = i
    counts = np.bincount(code_to_idx[code], minlength=len(_PERMS)).astype(float)
    total = counts.sum()
    if total <= 0:
        return 0.0
    p = counts / total
    p = p[p > 0]
    return float(-(p * np.log(p)).sum() / _LOG_FACTORIAL)


def spectral_entropy(x: np.ndarray) -> float:
    """Normalized spectral entropy of the window's power spectrum (0..1)."""
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < 8:
        return 0.0
    centered = x - np.mean(x)
    spec = np.abs(np.fft.rfft(centered * np.hanning(n))) ** 2
    total = float(spec.sum())
    if total <= 1e-12:
        return 0.0
    p = spec / total
    p = p[p > 0]
    return float(-(p * np.log(p)).sum() / np.log(len(p)))


def vibration_complexity_features(seg_x: np.ndarray, seg_y: np.ndarray, seg_z: np.ndarray) -> list[float]:
    """6 nonlinear/complexity features per accelerometer channel, in a fixed order.

    Order per channel (x, y, z): [sampen, apEn, dfa, hurst, permEn, specEn].
    """
    feats: list[float] = []
    for seg in (seg_x, seg_y, seg_z):
        seg = np.asarray(seg, dtype=np.float64)
        std = float(np.std(seg))
        if std > 1e-12:
            # One distance-matrix build per channel feeds both SampEn and ApEn.
            c_m, c_m1 = _entropy_counts(seg, 0.2 * std, 2)
            sampen = _sampen_from_counts(c_m, c_m1)
            apen = _apen_from_counts(c_m, c_m1, len(seg), 2)
        else:
            sampen = 0.0
            apen = 0.0
        feats.extend(
            [
                sampen,
                apen,
                dfa_alpha(seg),
                hurst_exponent(seg),
                permutation_entropy(seg),
                spectral_entropy(seg),
            ]
        )
    # Guarantee the model/scaler never sees NaN/Inf (constant or degenerate windows).
    return [f if math.isfinite(f) else 0.0 for f in feats]


if __name__ == "__main__":
    # Quick self-test on a synthetic vibration-like signal and a constant signal.
    rng = np.random.default_rng(0)
    t = np.arange(60)
    vib = np.sin(2 * np.pi * 0.5 / 60 * t) + 0.3 * rng.standard_normal(60)  # oscillation + noise
    const = np.ones(60)
    feats = vibration_complexity_features(vib, vib * 0.5, np.zeros(60))
    print("complexity features (3 channels x 6):", len(feats))
    print("all finite:", all(math.isfinite(f) for f in feats))
    print("values:", [round(f, 4) for f in feats])
    const_feats = vibration_complexity_features(const, const, const)
    print("constant-signal all finite:", all(math.isfinite(f) for f in const_feats), "| hurst:", round(const_feats[3], 4))