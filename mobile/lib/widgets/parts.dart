import 'package:material_ui/material_ui.dart';

import '../field/source.dart';
import '../theme.dart';

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

String clockText(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
String dayText(DateTime t) => '${t.day} ${_months[t.month - 1]} ${t.year}, ${clockText(t)}';

String lengthText(int seconds) {
  final m = seconds ~/ 60;
  if (m >= 60) return '${m ~/ 60} h ${m % 60} min';
  return m > 0 ? '$m min ${seconds % 60} s' : '$seconds s';
}

String sizeText(num bytes) => bytes >= 1e9
    ? '${(bytes / 1e9).toStringAsFixed(bytes < 1e10 ? 1 : 0)} GB'
    : '${(bytes / 1e6).round()} MB';

enum Tone { plain, good, warn, bad }

Color toneColor(BuildContext context, Tone tone) => switch (tone) {
  Tone.plain => Theme.of(context).colorScheme.onSurfaceVariant,
  Tone.good => Tones.of(context).good,
  Tone.warn => Tones.of(context).warn,
  Tone.bad => Theme.of(context).colorScheme.error,
};

/// A titled block of rows.
class Section extends StatelessWidget {
  const Section({super.key, required this.title, this.trailing, required this.children});
  final String title;
  final Widget? trailing;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 10,
        children: [
          Row(
            children: [
              Expanded(child: Text(title, style: Theme.of(context).textTheme.titleMedium)),
              ?trailing,
            ],
          ),
          ...children,
        ],
      ),
    ),
  );
}

/// A label with its value, readable at arm's length.
class Fact extends StatelessWidget {
  const Fact(this.label, this.value, {super.key, this.tone = Tone.plain});
  final String label, value;
  final Tone tone;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 12,
    children: [
      SizedBox(
        width: 112,
        child: Text(label, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      ),
      Expanded(
        child: Text(
          value,
          style: TextStyle(
            fontWeight: FontWeight.w500,
            color: tone == Tone.plain ? null : toneColor(context, tone),
          ),
        ),
      ),
    ],
  );
}

class Notice extends StatelessWidget {
  const Notice(this.text, {super.key, this.tone = Tone.warn, this.action});
  final String text;
  final Tone tone;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final color = toneColor(context, tone);
    return Semantics(
      liveRegion: tone == Tone.bad,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 8,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 10,
              children: [
                Icon(
                  tone == Tone.plain ? Icons.info_outline : Icons.warning_amber_rounded,
                  color: color,
                  size: 20,
                ),
                Expanded(child: Text(text)),
              ],
            ),
            ?action,
          ],
        ),
      ),
    );
  }
}

class Empty extends StatelessWidget {
  const Empty(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(32),
    child: Text(text, textAlign: TextAlign.center),
  );
}

/// Loads something once, with a retry when the robot could not be reached.
class Loader<T> extends StatefulWidget {
  const Loader({super.key, required this.load, required this.builder});
  final Future<T> Function() load;
  final Widget Function(BuildContext context, T value, Future<void> Function() reload) builder;

  @override
  State<Loader<T>> createState() => _LoaderState<T>();
}

class _LoaderState<T> extends State<Loader<T>> {
  T? _value;
  String? _problem;
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final value = await widget.load();
      if (!mounted) return;
      setState(() {
        _value = value;
        _loaded = true;
        _problem = null;
      });
    } on FieldProblem catch (e) {
      if (mounted) setState(() => _problem = e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_problem != null) {
      return ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.all(16),
        children: [
          Notice(
            _problem!,
            tone: Tone.bad,
            action: OutlinedButton(onPressed: _load, child: const Text('Try again')),
          ),
        ],
      );
    }
    if (!_loaded) {
      return const Padding(
        padding: EdgeInsets.all(48),
        child: Center(child: CircularProgressIndicator()),
      );
    }
    return widget.builder(context, _value as T, _load);
  }
}
