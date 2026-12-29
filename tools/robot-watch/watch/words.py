"""Writes what the cameras see as short plain sentences, because the decision model reads text and not pictures."""
NUM = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
num = lambda n: NUM[n] if n < len(NUM) else str(n)
WEAR = {'yes': 'wearing a helmet', 'no': 'not wearing a helmet', 'not clear': 'helmet not clear'}
WHERE = {'front': {}, 'rear': {'in front': 'behind the robot', 'left': "behind, on the robot's right", 'right': "behind, on the robot's left"}}  # the rules say where in the picture
NEAR = ['close', 'at middle distance', 'far away']


def scene_text(scenes):
    """scenes: what each watched camera sees, by its name, or None when it can't see."""
    out, things = [], []
    for camera, scene in scenes.items():
        out.append('The robot looks %s with its %s camera.' % ({'front': 'ahead', 'rear': 'back'}[camera], camera))
        if scene is None:
            out.append("This camera can't see anything now.")
            continue
        for group, one, many in (('people', 'person', 'people'), ('vehicles', 'vehicle', 'vehicles'), ('animals', 'animal', 'animals')):
            found = scene[group]
            if found or group != 'animals':
                out.append('No %s are in view.' % many if not found else '%s %s in view.' % (num(len(found)), one + ' is' if len(found) == 1 else many + ' are'))
            for i, x in enumerate(found[:10], 1):
                place = '%s, %s' % (x['how_near'], WHERE[camera].get(x['where'], x['where']))
                out.append('%s %d is %s%s%s.' % (one.capitalize(), i, '' if group == 'people' else 'a %s, ' % x['kind'], place, ', ' + WEAR[x['helmet']] if group == 'people' else ''))
                things.append((NEAR.index(x['how_near']), len(things), one, place))
    # This last sentence helps small models. Without it, and with an earlier wording, Kev said "Go on" in 9 of 15 made-up scenes with somebody close.
    return ' '.join(out + ['The nearest is a%s %s, %s.' % ('n' if min(things)[2] == 'animal' else '', *min(things)[2:]) if things else 'No person or vehicle is near.'])
