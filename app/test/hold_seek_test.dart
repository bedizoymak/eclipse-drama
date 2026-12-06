import 'package:eclipse_drama/features/player/hold_seek.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('rate follows clamp(1.00 + 0.50 t, 1.01, 2.00)', () {
    expect(holdRate(0), 1.01);
    expect(holdRate(0.01), 1.01, reason: 'floor below 0.02 s');
    expect(holdRate(0.5), closeTo(1.25, 1e-12));
    expect(holdRate(1.00), 1.5);
    expect(holdRate(1.55), closeTo(1.775, 1e-12));
    expect(holdRate(2.00), 2.0);
    expect(holdRate(2.5), 2.0, reason: 'capped at ×2.00');
    expect(holdRate(60), 2.0);
  });

  test('ramp is continuous and never decreases', () {
    var prev = holdRate(0);
    for (var ms = 0; ms <= 5000; ms += 5) {
      final r = holdRate(ms / 1000);
      expect(r, greaterThanOrEqualTo(prev));
      expect(r - prev, lessThan(0.01), reason: 'no discrete steps at $ms ms');
      prev = r;
    }
  });

  test('labels: ×1.01, ×1.50, ×1.78 at 1.55 s, ×2.00', () {
    expect(formatHoldRate(holdRate(0)), '×1.01');
    expect(formatHoldRate(holdRate(1.0)), '×1.50');
    expect(formatHoldRate(holdRate(1.55)), '×1.78');
    expect(formatHoldRate(holdRate(2.0)), '×2.00');
    expect(formatHoldRate(holdRate(9.0)), '×2.00');
  });

  test('distance is the integral of the rate (same curve for rewind)', () {
    expect(holdDistance(0), 0);
    // numeric integration with 1 ms steps
    double integral(double t) {
      var s = 0.0;
      for (var i = 0; i < (t * 1000).round(); i++) {
        s += holdRate((i + 0.5) / 1000) / 1000;
      }
      return s;
    }

    for (final t in [0.01, 0.5, 1.0, 1.55, 2.0, 3.0, 10.0]) {
      expect(holdDistance(t), closeTo(integral(t), 1e-3), reason: 't=$t');
    }
    expect(holdDistance(1.0), closeTo(1.2501, 1e-4));
    expect(holdDistance(2.0), closeTo(3.0001, 1e-4));
    expect(holdDistance(3.0), closeTo(5.0001, 1e-4), reason: '+2 s/s at cap');
  });

  test('clock format', () {
    expect(formatClock(const Duration(seconds: 207)), '3:27');
    expect(formatClock(const Duration(seconds: 5)), '0:05');
    expect(formatClock(const Duration(seconds: -3)), '0:00');
  });
}
