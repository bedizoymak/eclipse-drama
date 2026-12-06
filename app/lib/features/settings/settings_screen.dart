import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../../core/i18n/app_strings.dart';
import '../../theme/eclipse_theme.dart';
import '../tv/tv_screen.dart';

class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(strings.settings,
            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w900)),
        const SizedBox(height: 16),
        ListTile(
          leading: const Icon(Icons.dns_outlined),
          title: Text(strings.connectedTo),
          subtitle: Text(runtime.serverUrl,
              style: const TextStyle(color: EclipseColors.muted)),
        ),
        ListTile(
          key: const Key('settings-language'),
          leading: const Icon(Icons.translate_outlined),
          title: Text(strings.language),
          subtitle: Text(AppStrings.languageNameFor(runtime.localeCode)),
          onTap: () => showModalBottomSheet<void>(
            context: context,
            showDragHandle: true,
            builder: (sheet) => SafeArea(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final l in runtime.supportedLocaleCodes)
                    ListTile(
                      title: Text(AppStrings.languageNameFor(l)),
                      trailing: l == runtime.localeCode
                          ? const Icon(Icons.check_circle)
                          : null,
                      onTap: () {
                        runtime.setLocale(l);
                        Navigator.of(sheet).pop();
                      },
                    ),
                ],
              ),
            ),
          ),
        ),
        ListTile(
          key: const Key('settings-tv'),
          leading: const Icon(Icons.cast_rounded),
          title: Text(strings.tvRemote),
          subtitle: Text(strings.tvHowTo,
              maxLines: 2, overflow: TextOverflow.ellipsis),
          onTap: () => openTvScreen(context),
        ),
        const Divider(),
        ListTile(
          key: const Key('settings-signout'),
          leading: const Icon(Icons.logout),
          title: Text(strings.signOut),
          onTap: runtime.signOut,
        ),
      ],
    );
  }
}
