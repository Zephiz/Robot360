"""Writes what the camera sees as short plain sentences, because the decision model reads text and not pictures."""
NUM = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
num = lambda n: NUM[n] if n < len(NUM) else str(n)
WEAR = {'yes': 'wearing a helmet', 'no': 'not wearing a helmet', 'not clear': 'helmet not clear'}


def scene_text(scene):
    p, v = scene['people'], scene['vehicles']
    out = ['The robot looks ahead with its front camera.']
    out.append('No people are in view.' if not p else '%s %s in view.' % (num(len(p)), 'person is' if len(p) == 1 else 'people are'))
    out += ['Person %d is %s, %s, %s.' % (i, q['how_near'], q['where'], WEAR[q['helmet']]) for i, q in enumerate(p, 1)]
    out.append('No vehicles are in view.' if not v else '%s %s in view.' % (num(len(v)), 'vehicle is' if len(v) == 1 else 'vehicles are'))
    out += ['Vehicle %d is a %s, %s, %s.' % (i, q['kind'], q['how_near'], q['where']) for i, q in enumerate(v, 1)]
    return ' '.join(out)
