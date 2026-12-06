/// Press-and-hold seeking: one continuous speed curve, used for both
/// fast-forward (right side) and rewind (left side).
///
///   rate(t) = clamp(1.00 + 0.50 * t, 1.01, 2.00)   (t = seconds held)
///
/// ×1.01 at the start, ×1.50 at 1.00 s, ×1.775 (shown ×1.78) at 1.55 s and
/// ×2.00 from 2.00 s on.
library;

const double kHoldMinRate = 1.01;
const double kHoldMaxRate = 2.0;
const double kHoldSlope = 0.5; // rate gained per second held

/// Hold time at which the linear ramp leaves the ×1.01 floor (0.02 s).
const double _tFloor = (kHoldMinRate - 1.0) / kHoldSlope;

/// Hold time at which the ramp reaches the ×2.00 cap (2.00 s).
const double _tCap = (kHoldMaxRate - 1.0) / kHoldSlope;

/// Speed multiplier after holding for [t] seconds.
double holdRate(double t) {
  if (t.isNaN || t <= 0) return kHoldMinRate;
  return (1.0 + kHoldSlope * t).clamp(kHoldMinRate, kHoldMaxRate).toDouble();
}

/// Seconds of media traversed after holding for [t] seconds, i.e. the
/// integral of [holdRate] from 0 to t. Rewind seeks back by exactly this much,
/// so it moves at the same speed curve as fast-forward.
double holdDistance(double t) {
  if (t.isNaN || t <= 0) return 0;
  if (t <= _tFloor) return kHoldMinRate * t;
  double ramp(double x) => x + kHoldSlope * x * x / 2; // ∫(1 + 0.5x)dx
  const atFloor = kHoldMinRate * _tFloor;
  if (t <= _tCap) return atFloor + ramp(t) - ramp(_tFloor);
  return atFloor + ramp(_tCap) - ramp(_tFloor) + kHoldMaxRate * (t - _tCap);
}

/// "×1.78" style label: two decimals, halves rounded up (1.775 -> 1.78).
String formatHoldRate(double rate) {
  final cents = (rate * 100 + 1e-6).round();
  return '×${(cents ~/ 100)}.${(cents % 100).toString().padLeft(2, '0')}';
}

/// "m:ss" for a position.
String formatClock(Duration d) {
  final s = d.isNegative ? 0 : d.inSeconds;
  return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
}
