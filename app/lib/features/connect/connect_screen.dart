import 'package:flutter/material.dart';

import '../../core/api/models.dart';
import '../../core/i18n/app_strings.dart';
import '../../theme/eclipse_theme.dart';

class ConnectScreen extends StatefulWidget {
  const ConnectScreen({
    required this.initialServerUrl,
    required this.locale,
    required this.onConnect,
    required this.onLocaleChanged,
    this.sessionExpired = false,
    super.key,
  });

  final String initialServerUrl;
  final String locale;
  final bool sessionExpired;
  final Future<void> Function(String serverUrl, String password) onConnect;
  final void Function(String locale) onLocaleChanged;

  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> {
  late final TextEditingController server =
      TextEditingController(text: widget.initialServerUrl);
  final password = TextEditingController();
  bool busy = false;
  String? error;

  AppStrings get strings => AppStrings(widget.locale);

  Future<void> _submit() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.onConnect(server.text, password.text);
    } on AppApiException catch (e) {
      if (mounted) {
        setState(() => error = e.statusCode == 401 || e.code == 'APP_NETWORK'
            ? '${strings.connectFailed}\n${e.message}'
            : e.message);
      }
    } catch (e) {
      if (mounted) setState(() => error = '${strings.connectFailed}\n$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  void dispose() {
    server.dispose();
    password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tr = AppStrings.languageKey(widget.locale) == 'tr';
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      key: const Key('connect-locale'),
                      onPressed: () =>
                          widget.onLocaleChanged(tr ? 'en-US' : 'tr-TR'),
                      child: Text(tr ? 'English' : 'Türkçe'),
                    ),
                  ),
                  Image.asset('assets/visuals/eclipse-mark.png',
                      height: 96, fit: BoxFit.contain),
                  const SizedBox(height: 12),
                  const Text(
                    'Eclipse Stream',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 28, fontWeight: FontWeight.w900),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    strings.connectTitle,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: EclipseColors.muted),
                  ),
                  if (widget.sessionExpired) ...[
                    const SizedBox(height: 12),
                    Text(
                      strings.sessionExpired,
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: EclipseColors.gold),
                    ),
                  ],
                  const SizedBox(height: 24),
                  TextField(
                    key: const Key('connect-server'),
                    controller: server,
                    keyboardType: TextInputType.url,
                    autocorrect: false,
                    decoration: InputDecoration(
                      labelText: strings.serverUrl,
                      prefixIcon: const Icon(Icons.dns_outlined),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    key: const Key('connect-password'),
                    controller: password,
                    obscureText: true,
                    onSubmitted: (_) => busy ? null : _submit(),
                    decoration: InputDecoration(
                      labelText: strings.password,
                      prefixIcon: const Icon(Icons.lock_outline),
                    ),
                  ),
                  if (error != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      error!,
                      key: const Key('connect-error'),
                      style: const TextStyle(color: Colors.redAccent),
                    ),
                  ],
                  const SizedBox(height: 20),
                  FilledButton(
                    key: const Key('connect-submit'),
                    onPressed: busy ? null : _submit,
                    child: busy
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(strings.connect),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
