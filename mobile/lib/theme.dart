import 'package:material_ui/material_ui.dart';

// Everything about the look is in this file, so it can follow the Field design once that is approved.
const brand = Color(0xFF007968);

class Tones extends ThemeExtension<Tones> {
  const Tones({
    required this.good,
    required this.warn,
    required this.wall,
    required this.floor,
    required this.unknown,
    required this.route,
    required this.walked,
    required this.mark,
  });

  final Color good, warn, wall, floor, unknown, route, walked, mark;

  static const light = Tones(
    good: Color(0xFF0B7A5B),
    warn: Color(0xFF8A5200),
    wall: Color(0xFF22313D),
    floor: Color(0xFFFFFFFF),
    unknown: Color(0xFFDDE4E8),
    route: Color(0xFF0D72B8),
    walked: Color(0xFFE0670A),
    mark: Color(0xFFC2185B),
  );
  static const dark = Tones(
    good: Color(0xFF63D6B1),
    warn: Color(0xFFFFB95C),
    wall: Color(0xFFE6EDF1),
    floor: Color(0xFF26323A),
    unknown: Color(0xFF141B20),
    route: Color(0xFF67B7F0),
    walked: Color(0xFFFF9A4D),
    mark: Color(0xFFFF7FAE),
  );

  static Tones of(BuildContext context) => Theme.of(context).extension<Tones>()!;

  @override
  Tones copyWith() => this;
  @override
  Tones lerp(Tones? other, double t) => t < 0.5 || other == null ? this : other;
}

ThemeData appTheme(Brightness brightness) {
  final scheme = ColorScheme.fromSeed(seedColor: brand, brightness: brightness);
  return ThemeData(
    colorScheme: scheme,
    extensions: [brightness == Brightness.light ? Tones.light : Tones.dark],
    cardTheme: CardThemeData(
      elevation: 0,
      margin: EdgeInsets.zero,
      color: scheme.surfaceContainerLow,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
    ),
    inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder()),
  );
}
