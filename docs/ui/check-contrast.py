# Checks WCAG 2 contrast, APCA lightness contrast (Lc, for text) and sRGB gamut for the app's token pairs.
# APCA because dark greys can pass WCAG 2 and still read faint (D-292): text needs Lc 75, secondary 60, tertiary 45.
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
pairs=[('text','surface',4.5),('text-secondary','surface',4.5),('text-tertiary','surface',4.5),('text-tertiary','surface-subtle',4.5),('text-tertiary','surface-raised',4.5),('text-secondary','surface-raised',4.5),('text-secondary','bg',4.5),('link','surface',4.5),
 ('primary-foreground','primary',4.5),('gov-supports','gov-supports-bg',4.5),('gov-unverified','gov-unverified-bg',4.5),('gov-contradicts','gov-contradicts-bg',4.5),('on-gov-blocked','gov-blocked',4.5),('gov-neutral','gov-neutral-bg',4.5),
 ('gov-supports','surface',4.5),('gov-unverified','surface',4.5),('gov-contradicts','surface',4.5),('focus','surface',3),('focus','bg',3),('focus','surface-subtle',3),('focus','track',3),('focus','surface-selected',3),
 ('text-tertiary','gov-supports-bg',4.5),('text-tertiary','gov-unverified-bg',4.5),('text-tertiary','gov-contradicts-bg',4.5),('text-secondary','gov-neutral-bg',4.5),('text-secondary','gov-supports-bg',4.5),('text-secondary','gov-unverified-bg',4.5),('text-secondary','gov-contradicts-bg',4.5),('gov-supports-border','surface',1.5),('border','surface',1.1),('input','surface',3),('input','surface-raised',3),('input','surface-subtle',3),('input','canvas',3),('border-strong','surface',1.3),('gray-700','gray-100',4.5),('blue-700','blue-50',4.5),('activity','surface',4.5),('activity','surface-subtle',3),
 # D-206: canvas, the guidance strip, the Overdue chip, identity hues on their tints and on white
 ('text-tertiary','canvas',4.5),('text-secondary','canvas',4.5),('text','canvas',4.5),('focus','canvas',3),('blue-text','blue-soft',4.5),('text','blue-soft',4.5),('on-you-chip','blue-600',4.5),('text-secondary','paper',4.5),('divider','surface',1.03),
 ('id-violet','id-violet-bg',4.5),('id-violet','surface',4.5),('id-teal','id-teal-bg',4.5),('id-teal','surface',4.5),('id-orchid','id-orchid-bg',4.5),('id-orchid','surface',4.5),('id-cyan','id-cyan-bg',4.5),('id-cyan','surface',4.5),('id-slate','id-slate-bg',4.5),('id-slate','surface',4.5)]
def apca(f,b,t):
    # APCA 0.0.98G (W3C silver draft constants), on the token values.
    def Y(s):
        lin,_=oklch2srgb(res(s,t)); enc=[12.92*x if x<=0.0031308 else 1.055*x**(1/2.4)-0.055 for x in lin]
        y=sum(k*x**2.4 for k,x in zip((0.2126729,0.7151522,0.0721750),enc))
        return y if y>0.022 else y+(0.022-y)**1.414
    yt,yb=Y('var(--%s)'%f),Y('var(--%s)'%b)
    if abs(yb-yt)<0.0005: return 0.0
    if yb>yt: c=(yb**0.56-yt**0.57)*1.14; return 0.0 if c<0.1 else (c-0.027)*100
    c=(yb**0.65-yt**0.62)*1.14; return 0.0 if c>-0.1 else -(c+0.027)*100
apca_pairs=[(f,b,need) for f,need in (('text',75),('text-secondary',60),('text-tertiary',45)) for b in ('surface','surface-raised','surface-subtle','canvas')]
low=0
for name,t in (('light',light),('dark',dark)):
    print('==',name)
    for f,b,need in pairs:
        if f not in t or b not in t:
            print(f"MISSING {f} on {b}"); low+=1; continue
        r,ok=cr('var(--%s)'%f,'var(--%s)'%b,t)
        low+=r<need
        print(f"{'OK ' if r>=need else 'LOW'} {r:5.2f} (need {need}) {f} on {b}{'' if ok else '  [out of sRGB gamut, clipped]'}")
    for f,b,need in apca_pairs:
        if f not in t or b not in t:
            print(f"MISSING {f} on {b}"); low+=1; continue
        lc=abs(apca(f,b,t)); low+=lc<need
        print(f"{'OK ' if lc>=need else 'LOW'} Lc {lc:5.1f} (need {need}) {f} on {b}")
sys.exit(1 if low else 0)
