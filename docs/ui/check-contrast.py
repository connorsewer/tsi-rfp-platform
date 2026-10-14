# Checks WCAG contrast and sRGB gamut for the app's token pairs.
# Usage: python3 docs/ui/check-contrast.py [src/app/globals.css]   (any LOW line is a failure; exits 1 then)
import re,math,sys
css=open(sys.argv[1] if len(sys.argv)>1 else 'src/app/globals.css').read()
def block(sel):
    m=re.search(re.escape(sel)+r'\s*\{(.*?)\n\}',css,re.S); return m.group(1)
def parse(b):
    return dict(re.findall(r'--([\w-]+):\s*([^;]+);',b))
light=parse(block(':root')); dark={**light,**parse(block(':root[data-theme="dark"]'))}
def res(v,t):
    v=v.strip()
    m=re.match(r'var\(--([\w-]+)\)',v)
    return res(t[m.group(1)],t) if m else v
def oklch2srgb(s):
    L,C,H=[float(x) for x in re.findall(r'[\d.]+',s)[:3]]
    a=C*math.cos(math.radians(H)); b=C*math.sin(math.radians(H))
    l_=L+0.3963377774*a+0.2158037573*b; m_=L-0.1055613458*a-0.0638541728*b; s_=L-0.0894841775*a-1.2914855480*b
    l,m,s=l_**3,m_**3,s_**3
    r=4.0767416621*l-3.3077115913*m+0.2309699292*s; g=-1.2684380046*l+2.6097574011*m-0.3413193965*s; bb=-0.0041960863*l-0.7034186147*m+1.7076147010*s
    return [min(1,max(0,x)) for x in (r,g,bb)], all(-0.001<=x<=1.001 for x in (r,g,bb))
def lum(rgb): return sum(k*x for k,x in zip((0.2126,0.7152,0.0722),rgb))
def cr(f,b,t):
    F,okf=oklch2srgb(res(f,t)); B,okb=oklch2srgb(res(b,t)); a,c=lum(F)+.05,lum(B)+.05
    return max(a,c)/min(a,c), okf and okb
pairs=[('text','surface',4.5),('text-secondary','surface',4.5),('text-tertiary','surface',4.5),('text-tertiary','surface-subtle',4.5),('text-secondary','bg',4.5),('link','surface',4.5),
 ('primary-foreground','primary',4.5),('gov-supports','gov-supports-bg',4.5),('gov-unverified','gov-unverified-bg',4.5),('gov-contradicts','gov-contradicts-bg',4.5),('on-gov-blocked','gov-blocked',4.5),('gov-neutral','gov-neutral-bg',4.5),
 ('gov-supports','surface',4.5),('gov-unverified','surface',4.5),('gov-contradicts','surface',4.5),('focus','surface',3),('focus','bg',3),('focus','surface-subtle',3),('focus','track',3),('focus','surface-selected',3),
 ('text-tertiary','gov-supports-bg',4.5),('text-tertiary','gov-unverified-bg',4.5),('text-tertiary','gov-contradicts-bg',4.5),('text-secondary','gov-neutral-bg',4.5),('text-secondary','gov-supports-bg',4.5),('text-secondary','gov-unverified-bg',4.5),('text-secondary','gov-contradicts-bg',4.5),('gov-supports-border','surface',1.5),('border','surface',1.1),('border-strong','surface',1.3),('gray-700','gray-100',4.5),('blue-700','blue-50',4.5),('activity','surface',4.5),('activity','surface-subtle',3),
 # D-206: canvas, the guidance strip, the Overdue chip, identity hues on their tints and on white
 ('text-tertiary','canvas',4.5),('text-secondary','canvas',4.5),('text','canvas',4.5),('focus','canvas',3),('blue-text','blue-soft',4.5),('text','blue-soft',4.5),('on-you-chip','blue-600',4.5),('text-secondary','paper',4.5),('divider','surface',1.03),
 ('id-violet','id-violet-bg',4.5),('id-violet','surface',4.5),('id-teal','id-teal-bg',4.5),('id-teal','surface',4.5),('id-orchid','id-orchid-bg',4.5),('id-orchid','surface',4.5),('id-cyan','id-cyan-bg',4.5),('id-cyan','surface',4.5),('id-slate','id-slate-bg',4.5),('id-slate','surface',4.5)]
low=0
for name,t in (('light',light),('dark',dark)):
    print('==',name)
    for f,b,need in pairs:
        if f not in t or b not in t:
            print(f"MISSING {f} on {b}"); low+=1; continue
        r,ok=cr('var(--%s)'%f,'var(--%s)'%b,t)
        low+=r<need
        print(f"{'OK ' if r>=need else 'LOW'} {r:5.2f} (need {need}) {f} on {b}{'' if ok else '  [out of sRGB gamut, clipped]'}")
sys.exit(1 if low else 0)
