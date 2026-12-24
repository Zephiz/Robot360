import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../session.dart';
import '../widgets/parts.dart';
import 'connect.dart';
import 'maps.dart';
import 'robot.dart';
import 'runs.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.session, required this.onLeave, this.openClips});
  final Session session;
  final Future<void> Function() onLeave;
  final OpenClips? openClips;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.session,
    builder: (context, _) {
      final session = widget.session;
      return Scaffold(
        appBar: AppBar(
          title: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [Text(session.source.name), Freshness(session)],
          ),
          actions: [
            TextButton(
              onPressed: widget.onLeave,
              child: Text(session.source.isSample ? 'Close' : 'Sign out'),
            ),
          ],
        ),
        body: Column(
          children: [
            if (session.source.isSample)
              const Padding(
                padding: EdgeInsets.fromLTRB(16, 8, 16, 0),
                child: Notice('Sample data. No robot is connected.', tone: Tone.plain),
              ),
            if (session.problem != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                child: Notice(
                  session.stale && !session.signedOut
                      ? '${session.problem!.message} The robot may still be moving or recording.'
                      : session.problem!.message,
                  tone: Tone.bad,
                  action: session.signedOut
                      ? OutlinedButton(onPressed: widget.onLeave, child: const Text('Sign in again'))
                      : OutlinedButton(onPressed: session.refresh, child: const Text('Try now')),
                ),
              ),
            Expanded(
              child: IndexedStack(
                index: _tab,
                children: [
                  RobotScreen(session: session),
                  MapsScreen(session: session),
                  RunsScreen(session: session, openClips: widget.openClips),
                ],
              ),
            ),
          ],
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: _tab,
          // X5 clips open in their own screen and leave the chosen tab as it is.
          onDestinationSelected: (i) => i == 3 ? widget.openClips!() : setState(() => _tab = i),
          destinations: [
            const NavigationDestination(icon: Icon(Icons.smart_toy_outlined), label: 'Robot'),
            const NavigationDestination(icon: Icon(Icons.map_outlined), label: 'Maps'),
            const NavigationDestination(icon: Icon(Icons.route_outlined), label: 'Runs'),
            if (widget.openClips != null)
              const NavigationDestination(icon: Icon(Icons.threesixty), label: 'X5 clips'),
          ],
        ),
      );
    },
  );
}

/// How old the shown state is. It keeps counting when the robot stops answering.
class Freshness extends StatefulWidget {
  const Freshness(this.session, {super.key});
  final Session session;

  @override
  State<Freshness> createState() => _FreshnessState();
}

class _FreshnessState extends State<Freshness> {
  late final Timer _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));

  @override
  void initState() {
    super.initState();
    if (!widget.session.source.isSample) _tick;
  }

  @override
  void dispose() {
    if (!widget.session.source.isSample) _tick.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = widget.session;
    final updated = session.updated;
    final age = updated == null ? 0 : DateTime.now().difference(updated).inSeconds;
    final late = session.problem != null || age > 8;
    final (text, tone) = session.source.isSample
        ? ('Sample data', Tone.plain)
        : updated == null
        ? ('Connecting…', Tone.plain)
        : late
        ? ('Last answer ${lengthText(age)} ago', Tone.bad)
        : ('Connected', Tone.good);
    return Text(
      text,
      style: Theme.of(context).textTheme.bodySmall?.copyWith(color: toneColor(context, tone)),
    );
  }
}
