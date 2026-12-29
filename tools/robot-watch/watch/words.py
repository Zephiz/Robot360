"""Writes what the cameras see as short plain sentences, because the decision model reads text and not pictures."""
NUM = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
num = lambda n: NUM[n] if n < len(NUM) else str(n)
WEAR = {'yes': 'wearing a helmet', 'no': 'not wearing a helmet', 'not clear': 'helmet not clear'}
WHERE = {'front': {}, 'rear': {'in front': 'behind the robot', 'left': 'behind, left in the picture', 'right': 'behind, right in the picture'}}  # the rules say "in front" for the middle of any picture
NEAR = ['close', 'at middle distance', 'far away']


def scene_text(scenes):
    """scenes: what each watched camera sees, by its name, or None when it can't see."""
    out, things = [], []
    for camera, scene in scenes.items():
        out.append('The robot looks %s with its %s camera.' % ({'front': 'ahead', 'rear': 'back'}[camera], camera))
        if scene is None:
            out.append("This camera can't see anything now.")
            continue
        p, v, at = scene['people'], scene['vehicles'], lambda x: WHERE[camera].get(x['where'], x['where'])
        out.append('No people are in view.' if not p else '%s %s in view.' % (num(len(p)), 'person is' if len(p) == 1 else 'people are'))
        out += ['Person %d is %s, %s, %s.' % (i, x['how_near'], at(x), WEAR[x['helmet']]) for i, x in enumerate(p[:10], 1)]
        out.append('No vehicles are in view.' if not v else '%s %s in view.' % (num(len(v)), 'vehicle is' if len(v) == 1 else 'vehicles are'))
        out += ['Vehicle %d is a %s, %s, %s.' % (i, x['kind'], x['how_near'], at(x)) for i, x in enumerate(v[:10], 1)]
        things += [(NEAR.index(x['how_near']), kind, x['how_near'], at(x)) for kind, group in (('person', p), ('vehicle', v)) for x in group]
    # Without this last sentence Kev said "Go on" in 9 of 15 made-up scenes with somebody close, with it in 3 of 27. d1-Omni never did.
    return ' '.join(out + ['The nearest is a %s, %s, %s.' % min(things)[1:] if things else 'No person or vehicle is near.'])
