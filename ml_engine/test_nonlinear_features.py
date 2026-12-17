"""Tests for the nonlinear/complexity vibration feature module (Parkinson's-methodology transfer)."""
import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ml_engine"))
from nonlinear_features import (  # noqa: E402
    approximate_entropy,
    dfa_alpha,
    hurst_exponent,
    permutation_entropy,
    sample_entropy,
    spectral_entropy,
    vibration_complexity_features,
)


def _oscillation(seed=0, n=60):
    rng = np.random.default_rng(seed)
    t = np.arange(n)
    return np.sin(2 * np.pi * 0.5 / n * t) + 0.3 * rng.standard_normal(n)


def test_block_shape_and_finiteness():
    x = _oscillation()
    feats = vibration_complexity_features(x, x * 0.5, np.zeros(60))
    assert len(feats) == 18  # 6 per channel x 3 channels
    assert all(math.isfinite(f) for f in feats)


def test_degenerate_signals_are_finite():
    assert all(math.isfinite(f) for f in vibration_complexity_features(np.zeros(60), np.zeros(60), np.zeros(60)))
    assert all(math.isfinite(f) for f in vibration_complexity_features(np.ones(60), np.ones(60), np.ones(60)))


def test_entropy_distinguishes_signal_from_constant():
    # A noisy/oscillating signal has higher complexity than a constant one.
    assert sample_entropy(_oscillation()) > sample_entropy(np.ones(60))
    assert approximate_entropy(_oscillation()) > approximate_entropy(np.ones(60))


def test_permutation_entropy_bounds():
    # Permutation entropy is normalized to [0, 1].
    for sig in (_oscillation(), np.sin(np.linspace(0, 40, 60)), np.random.default_rng(1).standard_normal(60)):
        pe = permutation_entropy(sig)
        assert 0.0 <= pe <= 1.0 + 1e-9


def test_spectral_entropy_bounds():
    for sig in (_oscillation(), np.random.default_rng(2).standard_normal(60)):
        se = spectral_entropy(sig)
        assert 0.0 <= se <= 1.0 + 1e-9


def test_dfa_and_hurst_finite_and_reasonable():
    x = _oscillation()
    assert math.isfinite(dfa_alpha(x))
    assert math.isfinite(hurst_exponent(x))
    # Hurst of a constant signal should be the neutral 0.5 guard.
    assert hurst_exponent(np.ones(60)) == 0.5


def test_oscillation_vs_white_noise_complexity():
    # A smooth oscillation is more regular (lower entropy) than broadband noise.
    smooth = np.sin(np.linspace(0, 60, 60))
    noise = np.random.default_rng(3).standard_normal(60)
    assert permutation_entropy(smooth) < permutation_entropy(noise)