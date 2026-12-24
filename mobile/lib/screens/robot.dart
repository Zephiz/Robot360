import 'package:material_ui/material_ui.dart';

import '../field/models.dart';
import '../session.dart';
import '../widgets/parts.dart';
import '../widgets/plan_view.dart';

const _running = ['starting', 'running', 'stopping'];

String runStatus(String status, {bool manual = false, bool stopUnclear = false}) => switch (status) {
  _ when stopUnclear => 'Stop not confirmed',
  'starting' => 'Starting',
  'running' => manual ? 'Recording' : 'Walking the route',
  'stopping' => 'Stopping',
  'completed' => 'Completed',
  'stopped' => 'Stopped',
  'failed' => 'Failed',
  'interrupted' => 'Interrupted',
  _ => status,
};

Tone runTone(String status, {bool stopUnclear = false}) => switch (status) {
  _ when stopUnclear => Tone.bad,
  'completed' || 'running' => Tone.good,
  'failed' || 'interrupted' => Tone.bad,
  'stopped' => Tone.warn,
  _ => Tone.plain,
};

class RobotScreen extends StatelessWidget {
  const RobotScreen({super.key, required this.session});
  final Session session;

  @override
  Widget build(BuildContext context) {
    final state = session.state;
    if (state == null) {
      return session.problem == null ? const Center(child: CircularProgressIndicator()) : const SizedBox();
    }
    final run = state.run;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        _MapCard(session: session, state: state),
        const SizedBox(height: 12),
        if (run != null) ...[
          _RunCard(run: run, state: state, stale: session.stale),
          const SizedBox(height: 12),
        ],
        if (state.mapping || state.mappingUnclear) ...[_MappingCard(state), const SizedBox(height: 12)],
        _DeviceCard(state),
        const SizedBox(height: 12),
        Notice(
          [
            'This app only shows the robot. It cannot move or stop it, so keep the G20 in hand.',
            if (state.watching)
              state.controlled
                  ? 'Another device is in control and stays signed in.'
                  : 'No device is in control now.',
          ].join(' '),
          tone: Tone.plain,
        ),
      ],
    );
  }
}

class _MapCard extends StatelessWidget {
  const _MapCard({required this.session, required this.state});
  final Session session;
  final RobotState state;

  @override
  Widget build(BuildContext context) {
    final pose = state.pose;
    final (text, tone) = pose == null
        ? ('No position from the robot', Tone.warn)
        : pose.searching
        ? ('Finding its position…', Tone.warn)
        : !pose.located
        ? ('Lost. Check the controller.', Tone.bad)
        : (
            pose.confidence == null ? 'Located' : 'Located, ${(pose.confidence! * 100).round()}% sure',
            Tone.good,
          );
    return Section(
      title: state.activeMap.isEmpty ? 'No active map' : state.activeMap,
      children: [
        if (state.activeMap.isNotEmpty && state.hasRoutes)
          Loader<FloorPlan>(
            key: ValueKey(state.activeMap),
            load: () => session.source.floorPlan(state.activeMap),
            builder: (context, plan, _) => PlanView(
              plan: plan,
              // An old position would look like the robot's real one.
              pose: session.stale ? null : pose,
              label: 'Floor plan with the robot. $text',
            ),
          ),
        Fact(
          'Position',
          session.stale ? 'Unknown until the robot answers' : text,
          tone: session.stale ? Tone.warn : tone,
        ),
        if (state.mapWarning.isNotEmpty) Notice(state.mapWarning),
        if (state.problem.isNotEmpty) Notice(state.problem),
      ],
    );
  }
}

class _RunCard extends StatelessWidget {
  const _RunCard({required this.run, required this.state, required this.stale});
  final RunNow run;
  final RobotState state;

  /// The robot stopped answering, so this may be over by now.
  final bool stale;

  @override
  Widget build(BuildContext context) {
    final running = _running.contains(run.status);
    return Section(
      title: run.stopUnclear
          ? 'The robot may still be moving'
          : !running
          ? 'Last run'
          : (stale ? 'Run when the robot last answered' : 'Run going on now'),
      children: [
        Fact('Name', run.name),
        Fact(
          'State',
          runStatus(run.status, manual: run.manual, stopUnclear: run.stopUnclear),
          tone: stale ? Tone.plain : runTone(run.status, stopUnclear: run.stopUnclear),
        ),
        if (!run.manual && run.total > 0)
          Fact(
            'Points',
            running
                ? 'On point ${(run.current + 1).clamp(1, run.total)} of ${run.total}'
                : '${run.done} of ${run.total} reached',
          ),
        Fact('Time', lengthText(run.seconds)),
        for (final r in run.live)
          Fact(r.name, r.text, tone: r.ok == null || stale ? Tone.plain : (r.ok! ? Tone.good : Tone.bad)),
        if (run.error.isNotEmpty) Notice(run.error, tone: run.stopUnclear ? Tone.bad : Tone.warn),
        if (state.saving) const Notice('The robot is still saving the recordings.', tone: Tone.plain),
        if (state.unsaved)
          const Notice('This run could not be saved. Check the free space on the robot.', tone: Tone.bad),
      ],
    );
  }
}

class _MappingCard extends StatelessWidget {
  const _MappingCard(this.state);
  final RobotState state;

  @override
  Widget build(BuildContext context) => Section(
    title: 'Mapping',
    children: [
      Fact('Map', state.mappingName),
      Fact('State', switch (state.phase) {
        'starting' => 'Starting. Keep the robot still.',
        'building' => 'Building the map',
        'stopping' => 'Stopping',
        'checking' => 'Checking the saved map',
        'restore' => 'Field restarted during this walk. Open Field on the G20 to continue.',
        _ => 'Not confirmed. Check it in Field on the G20.',
      }, tone: state.mappingUnclear ? Tone.warn : Tone.good),
      if (state.mappingSeconds > 0) Fact('Time', lengthText(state.mappingSeconds)),
    ],
  );
}

class _DeviceCard extends StatelessWidget {
  const _DeviceCard(this.state);
  final RobotState state;

  @override
  Widget build(BuildContext context) {
    final x5 = state.x5;
    final (text, tone) = x5 == null
        ? ('Not set up in this version of Field', Tone.plain)
        : x5.waking
        ? ('Waking up', Tone.plain)
        // Field asks the camera only from its own recording screens, so "not checked" is normal here.
        : x5.contact == null
        ? ('Not checked yet', Tone.plain)
        : x5.contact!
        ? (x5.recording == true ? 'Recording' : 'Ready', Tone.good)
        : (x5.problem.isEmpty ? 'Unavailable' : x5.problem, Tone.warn);
    return Section(
      title: 'Recording',
      children: [
        if (!state.runActive) Fact('Robot', state.recording ? 'Recording' : 'Not recording'),
        Fact('X5', text, tone: tone),
        if (x5?.battery != null)
          Fact('X5 battery', '${x5!.battery!.round()}%', tone: x5.battery! < 20 ? Tone.warn : Tone.plain),
        if (x5?.freeBytes != null) Fact('X5 card', '${sizeText(x5!.freeBytes!)} free'),
        if (x5?.contact != null && x5?.checkedAt != null) Fact('X5 checked', clockText(x5!.checkedAt!)),
        if (state.freeBytes != null)
          Fact(
            'Robot space',
            '${sizeText(state.freeBytes!)} free',
            tone: state.freeBytes! < 5e9 ? Tone.warn : Tone.plain,
          ),
      ],
    );
  }
}
