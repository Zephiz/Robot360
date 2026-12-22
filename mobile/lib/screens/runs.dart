import 'package:material_ui/material_ui.dart';

import '../field/models.dart';
import '../field/source.dart';
import '../session.dart';
import '../widgets/parts.dart';
import '../widgets/plan_view.dart';
import 'connect.dart';
import 'robot.dart';

class RunsScreen extends StatelessWidget {
  const RunsScreen({super.key, required this.session, this.openClips});
  final Session session;
  final OpenClips? openClips;

  @override
  Widget build(BuildContext context) {
    final state = session.state;
    if (state == null) return const SizedBox();
    const old = Empty('This robot’s version of Field does not keep runs yet.');
    if (!state.hasRoutes) return old;
    return Loader<List<RunSummary>?>(
      key: ValueKey((state.run?.id, state.run?.status, state.run?.stopUnclear)),
      load: session.source.runs,
      builder: (context, runs, reload) => runs == null
          ? old
          : RefreshIndicator(
              onRefresh: reload,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.symmetric(vertical: 8),
                children: [
                  if (runs.isEmpty) const Empty('No runs yet.'),
                  for (final run in runs)
                    ListTile(
                      title: Text(run.name),
                      subtitle: Text(
                        [
                          if (run.started != null) dayText(run.started!),
                          if (run.place.isNotEmpty) run.place,
                          if (!run.manual) '${run.done} of ${run.total} points',
                          if (run.marks > 0) '${run.marks} marked',
                        ].join(' · '),
                      ),
                      trailing: Text(
                        runStatus(run.status, manual: run.manual, stopUnclear: run.stopUnclear),
                        style: TextStyle(
                          color: toneColor(context, runTone(run.status, stopUnclear: run.stopUnclear)),
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      onTap: () => Navigator.push(
                        context,
                        MaterialPageRoute<void>(
                          builder: (_) => RunScreen(source: session.source, run: run, openClips: openClips),
                        ),
                      ),
                    ),
                ],
              ),
            ),
    );
  }
}

const _fileState = {
  'saved': ('Saved', Tone.good),
  'oncamera': ('On the X5 card', Tone.good),
  'recording': ('Recording', Tone.plain),
  'incomplete': ('Not closed properly', Tone.bad),
  'missing': ('No file found', Tone.bad),
  'unconfirmed': ('Check the X5', Tone.warn),
};

class RunScreen extends StatelessWidget {
  const RunScreen({super.key, required this.source, required this.run, this.openClips});
  final FieldSource source;
  final RunSummary run;
  final OpenClips? openClips;

  Future<(RunDetail, FloorPlan?)> _load() async {
    final detail = await source.run(run.id);
    // The map may have been deleted since. The run is still worth showing.
    try {
      return (detail, run.map.isEmpty ? null : await source.floorPlan(run.map));
    } on FieldProblem catch (e) {
      if (e.signedOut || e.unreachable) rethrow;
      return (detail, null);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(run.name)),
    body: SafeArea(
      child: Loader<(RunDetail, FloorPlan?)>(
        load: _load,
        builder: (context, value, reload) {
          final (detail, plan) = value;
          final now = detail.summary;
          final clips = [for (final f in detail.files) ?f.clip];
          final hasX5 = detail.files.any((f) => f.kind == 'x5');
          return RefreshIndicator(
            onRefresh: reload,
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (plan == null)
                  const Notice('The map of this run is no longer on the robot.')
                else
                  PlanView(
                    plan: plan,
                    walked: detail.track,
                    route: detail.points,
                    marks: detail.marks,
                    label: 'Floor plan with the walked path of ${run.name}',
                  ),
                const SizedBox(height: 12),
                Section(
                  title: 'Run',
                  children: [
                    Fact(
                      'State',
                      runStatus(now.status, manual: now.manual, stopUnclear: now.stopUnclear),
                      tone: runTone(now.status, stopUnclear: now.stopUnclear),
                    ),
                    if (now.started != null) Fact('Started', dayText(now.started!)),
                    if (now.ended != null) Fact('Ended', dayText(now.ended!)),
                    if (now.map.isNotEmpty) Fact('Map', now.map),
                    if (!now.manual) Fact('Points', '${now.done} of ${now.total} reached'),
                    if (detail.parts > 1) Fact('Parts', '${detail.parts}, because it was continued'),
                    if (detail.error.isNotEmpty)
                      Notice(detail.error, tone: now.stopUnclear ? Tone.bad : Tone.warn),
                    if (detail.saving)
                      const Notice('The robot is still saving the recordings.', tone: Tone.plain),
                  ],
                ),
                const SizedBox(height: 12),
                Section(
                  title: 'Recordings',
                  children: [
                    if (detail.files.isEmpty) const Text('Nothing was recorded.'),
                    for (final f in detail.files)
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Fact(
                            detail.parts > 1 ? '${f.title} · ${f.part}' : f.title,
                            (_fileState[f.state]?.$1 ?? f.state) +
                                (f.bytes > 0 ? ', ${sizeText(f.bytes)}' : ''),
                            tone: _fileState[f.state]?.$2 ?? Tone.plain,
                          ),
                          Text(f.name, style: Theme.of(context).textTheme.bodySmall),
                          if (f.note.isNotEmpty) Text(f.note, style: Theme.of(context).textTheme.bodySmall),
                        ],
                      ),
                    if (hasX5 && openClips != null)
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.tonal(
                          onPressed: () => openClips!(clips),
                          child: const Text('Open the X5 clip in 360'),
                        ),
                      ),
                    if (hasX5 && openClips != null)
                      const Text(
                        'The clip is on the X5 card. Put the card in a reader on this phone, or copy the clip over first.',
                      ),
                  ],
                ),
                if (detail.marks.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Section(
                    title: 'Marked locations',
                    children: [
                      for (final (i, m) in detail.marks.indexed)
                        Fact(
                          '${i + 1}${m.time == null ? '' : ' · ${clockText(m.time!)}'}',
                          m.note.isEmpty ? 'No description' : m.note,
                        ),
                    ],
                  ),
                ],
              ],
            ),
          );
        },
      ),
    ),
  );
}
