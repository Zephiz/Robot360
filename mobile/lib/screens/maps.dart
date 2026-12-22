import 'package:material_ui/material_ui.dart';

import '../field/models.dart';
import '../field/source.dart';
import '../session.dart';
import '../widgets/parts.dart';
import '../widgets/plan_view.dart';

class MapsScreen extends StatelessWidget {
  const MapsScreen({super.key, required this.session});
  final Session session;

  @override
  Widget build(BuildContext context) {
    final state = session.state;
    if (state == null) return const SizedBox();
    if (!state.hasLibrary) return const Empty('This robot’s version of Field does not list saved maps.');
    return Loader<List<MapItem>>(
      key: ValueKey((state.activeMap, state.phase)),
      load: session.source.maps,
      builder: (context, maps, reload) => RefreshIndicator(
        onRefresh: reload,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.symmetric(vertical: 8),
          children: [
            if (maps.isEmpty) const Empty('No saved maps yet.'),
            for (final map in maps)
              ListTile(
                title: Text(map.name),
                subtitle: Text(
                  [
                    if (map.saved != null) dayText(map.saved!),
                    if (map.restriction.isNotEmpty) 'Can’t be used by the robot',
                  ].join(' · '),
                ),
                trailing: map.active
                    ? Text(
                        'Active',
                        style: TextStyle(color: toneColor(context, Tone.good), fontWeight: FontWeight.w600),
                      )
                    : const Icon(Icons.chevron_right),
                onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute<void>(
                    builder: (_) => MapScreen(source: session.source, map: map),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class MapScreen extends StatelessWidget {
  const MapScreen({super.key, required this.source, required this.map});
  final FieldSource source;
  final MapItem map;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(map.name)),
    body: SafeArea(
      child: Loader<(FloorPlan, MapPaths)>(
        load: () async => (await source.floorPlan(map.name), await source.mapPaths(map)),
        builder: (context, value, _) {
          final (plan, paths) = value;
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              PlanView(
                plan: plan,
                walked: paths.paths,
                label: 'Floor plan of ${map.name} with the walked path',
              ),
              const SizedBox(height: 12),
              Section(
                title: 'About this map',
                children: [
                  if (map.active) const Fact('In use', 'The robot is using this map', tone: Tone.good),
                  if (map.saved != null) Fact('Saved', dayText(map.saved!)),
                  if (paths.metres > 0) Fact('Walked', '${paths.metres.round()} m'),
                  if (map.restriction.isNotEmpty) Notice(map.restriction),
                  if (paths.warning.isNotEmpty) Notice(paths.warning),
                ],
              ),
            ],
          );
        },
      ),
    ),
  );
}
