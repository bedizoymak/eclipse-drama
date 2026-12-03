import 'package:flutter/material.dart';

import 'app/eclipse_app.dart';
import 'core/session/session_store.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(EclipseApp(store: PrefsSessionStore()));
}
