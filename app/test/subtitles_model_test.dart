import 'package:eclipse_drama/core/api/models.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('episode parses signed subtitle tracks and tolerates absence', () {
    final e = DramaEpisode.fromJson({
      'episodeId': 'e1',
      'episodeNumber': 1,
      'title': 'Bolum 1',
      'subtitles': [
        {'lang': 'tr', 'label': 'TR', 'url': '/media/x.vtt?sig=1'},
      ],
    });
    expect(e.subtitles.single.lang, 'tr');
    expect(e.subtitles.single.url, contains('.vtt'));
    expect(
      DramaEpisode.fromJson({'episodeId': 'e2', 'episodeNumber': 2}).subtitles,
      isEmpty,
    );
  });
}
