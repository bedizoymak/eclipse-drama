import 'package:eclipse_drama/core/carplay/carplay_bridge.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Future<void> send(String method) async {
    const codec = StandardMethodCodec();
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .handlePlatformMessage(
      'eclipse_drama/carplay',
      codec.encodeMethodCall(MethodCall(method)),
      (_) {},
    );
  }

  test('native CarPlay messages become bridge events', () async {
    CarPlayBridge.instance.start();
    final events = <CarPlayEvent>[];
    final sub = CarPlayBridge.instance.events.listen(events.add);

    await send('playbackStarted');
    await send('historyChanged');
    await send('somethingElse');
    await Future<void>.delayed(Duration.zero);

    expect(events, [CarPlayEvent.playbackStarted, CarPlayEvent.historyChanged]);
    await sub.cancel();
  });
}
