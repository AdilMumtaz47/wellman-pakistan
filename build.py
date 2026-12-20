import os, json, html
ROOT=os.path.dirname(os.path.abspath(__file__))
BASE="https://www.easyhiringpakistan.com"
WA="https://wa.me/923215252052"
EMAIL="easyhiringpakistan@gmail.com"
CATS=[("nursing","Nursing","Trained nursing support at home and in care settings, arranged through our office after identity and reference checks."),
("patient-attendant","Patient Attendant","Patient attendants for hospital stays and home care, day and night support arranged with care."),
("elder-care","Elder Care","Kind elder care at home, help with daily routine, medicine reminders and company for your parents."),
("maid","Maid","Maids for daily home help, cleaning and household routine, matched to your home and timings."),
("babysitter","Babysitter","Babysitters who care for children at home with patience, safety and a calm routine."),
("cook","Cook","Home cooks for daily meals and family food, matched to your taste and kitchen routine."),
("batman","Batman","Batman support for household and personal assistance duties, arranged through our office."),
("driver","Driver","Drivers for family, office and daily travel needs, licence and reference checked before placement.")]
CITIES=["Islamabad","Rawalpindi","Jhelum","Lahore","Abbottabad","Peshawar"]
def slug(s): return s.lower().replace(" ","-")
CSS="""*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#16233a;background:#f7fafc;line-height:1.65}
a{color:#0b6fa4}header{background:#fff;border-bottom:3px solid #1293cf;position:sticky;top:0;z-index:9}
.wrap{max-width:1180px;margin:auto;padding:0 22px}.bar{display:flex;align-items:center;gap:16px;padding:10px 22px;flex-wrap:nowrap}.logo-lockup{display:flex;align-items:center;gap:12px;text-decoration:none;flex:0 0 auto}
.bar img{height:62px;width:62px;object-fit:contain;display:block}.brand{font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-weight:900;font-size:25px;line-height:1;letter-spacing:-.4px;background:linear-gradient(90deg,#078fc4,#13b7e8 55%,#7b5ce0);-webkit-background-clip:text;background-clip:text;color:transparent;white-space:nowrap}.brand small{display:block;width:100%;text-align:center;margin-top:5px;padding-left:5.5px;font-size:12px;letter-spacing:5.5px;text-transform:uppercase;color:#5b4bc4;font-weight:800}
nav{display:flex;gap:15px;flex-wrap:nowrap;margin-left:auto}nav a{text-decoration:none;font-weight:700;font-size:14px;white-space:nowrap;color:#0b5f8c}nav a:hover{color:#7b5ce0}
.hero{background:linear-gradient(135deg,#0b4f7c,#1293cf);color:#fff;padding:56px 0}.hero h1{font-size:40px;line-height:1.2;margin:0 0 14px}
.btn{display:inline-block;background:#1faa55;color:#fff;padding:13px 22px;border-radius:10px;text-decoration:none;font-weight:800;margin:6px 8px 6px 0}
.btn.alt{background:#fff;color:#0b4f7c}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px;margin:22px 0}
.card{background:#fff;border:1px solid #dce7ef;border-radius:14px;padding:20px}.card h3{margin-top:0;color:#0b4f7c}
section{padding:34px 0}h2{color:#0b4f7c}.urdu{direction:rtl;text-align:right;font-size:18px;background:#fff8e6;border:1px solid #f0dfae;border-radius:14px;padding:20px}
.profile{border:2px dashed #9db8c9;background:#fbfdff}.badge{display:inline-block;background:#e6f3fa;color:#0b4f7c;border-radius:20px;padding:2px 12px;font-size:13px;font-weight:700}
form{background:#fff;border:1px solid #dce7ef;border-radius:14px;padding:22px}label{display:block;font-weight:700;margin:14px 0 5px}
input,select,textarea{width:100%;padding:12px;border:1px solid #b9cbd8;border-radius:9px;font:inherit}button{background:#1faa55;color:#fff;border:0;padding:13px 24px;border-radius:10px;font-weight:800;cursor:pointer;margin-top:16px}
footer{background:#10263d;color:#dce7ef;padding:34px 0;margin-top:20px}footer a{color:#fff}.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:18px}
.float{position:fixed;right:16px;bottom:16px;background:#1faa55;color:#fff;padding:13px 18px;border-radius:30px;text-decoration:none;font-weight:800;box-shadow:0 6px 18px rgba(0,0,0,.25)}
@media(max-width:980px){.bar{flex-wrap:wrap}nav{margin-left:0;flex-wrap:wrap}}@media(max-width:640px){.hero h1{font-size:30px}.brand{font-size:21px}.bar img{height:52px;width:52px}nav{gap:9px}nav a{font-size:13px}}"""
def page(path,title,desc,body,schema=None,crumb=None):
    url=BASE+("/" if path=="index.html" else "/"+path.replace("index.html",""))
    depth=path.count("/")
    rel="../"*depth if depth else "./"
    sch={"@context":"https://schema.org","@type":"EmploymentAgency","name":"Easy Hiring Pakistan","url":BASE+"/","email":EMAIL,"telephone":"+923215252052","areaServed":CITIES,"logo":BASE+"/images/logo.png"}
    schemas=[sch]
    if schema: schemas.append(schema)
    if crumb: schemas.append({"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Home","item":BASE+"/"},{"@type":"ListItem","position":2,"name":crumb,"item":url}]})
    nav=[("Home",""),("How It Works","how-it-works/"),("Safety","safety-verification/"),("Profiles","worker-profiles/"),("For Employers","for-employers/"),("For Job Seekers","for-job-seekers/"),("FAQ","faq/"),("Contact","contact/")]
    navhtml="".join(f'<a href="{rel}{u}">{n}</a>' for n,u in nav)
    foot_cats="".join(f'<div><a href="{rel}categories/{s}/">{n}</a></div>' for s,n,d in CATS)
    foot_cities="".join(f'<div><a href="{rel}cities/{slug(c)}/">{c}</a></div>' for c in CITIES)
    doc=f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)}</title>
<meta name="description" content="{html.escape(desc)}">
<link rel="canonical" href="{url}">
<link rel="icon" href="{rel}favicon.ico">
<meta property="og:title" content="{html.escape(title)}">
<meta property="og:description" content="{html.escape(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="{url}">
<meta property="og:image" content="{BASE}/images/logo.png">
<link rel="stylesheet" href="{rel}styles.css">
<script type="application/ld+json">{json.dumps(schemas)}</script>
</head>
<body>
<header><div class="wrap bar"><a class="logo-lockup" href="{rel}"><img src="{rel}images/logo.png" alt="Easy Hiring Pakistan logo"><span class="brand">Easy Hiring<small>Pakistan</small></span></a><nav>{navhtml}</nav></div></header>
<main>{body}</main>
<footer><div class="wrap cols"><div><strong>Easy Hiring Pakistan</strong><p>Trusted staff hiring and jobs service. Both sides talk to our office first, so contact details stay protected.</p><p><a href="{WA}">WhatsApp our office</a></p><p><a href="mailto:{EMAIL}">{EMAIL}</a></p></div><div><strong>Services</strong>{foot_cats}</div><div><strong>Cities</strong>{foot_cities}</div><div><strong>Company</strong><div><a href="{rel}about/">About</a></div><div><a href="{rel}apply/">Apply as Worker</a></div><div><a href="{rel}hire/">Hire Staff</a></div><div><a href="{rel}privacy/">Privacy Policy</a></div><div><a href="{rel}terms/">Terms</a></div></div></div></footer>
<a class="float" href="{WA}">WhatsApp Us</a>
</body>
</html>"""
    full=os.path.join(ROOT,path)
    os.makedirs(os.path.dirname(full) or ROOT,exist_ok=True)
    open(full,"w").write(doc)
    return url
urls=[]
def wa_btn(text="Chat on WhatsApp"): return f'<a class="btn" href="{WA}">{text}</a>'
cat_cards="".join(f'<div class="card"><h3>{n}</h3><p>{d}</p><a href="categories/{s}/">See {n} service</a></div>' for s,n,d in CATS)
city_cards="".join(f'<div class="card"><h3>{c}</h3><p>Staff hiring and job help in {c} through our office, with protected contact details.</p><a href="cities/{slug(c)}/">Staff in {c}</a></div>' for c in CITIES)
home=f"""<div class="hero"><div class="wrap"><h1>Trusted staff for your home, safe jobs for workers</h1><p>Easy Hiring Pakistan connects families and employers with checked staff for nursing, patient care, elder care, home help, cooking, childcare and driving. Both sides approach our office first. We check identity, police character certificate and references, then we connect the right people with safety for both sides.</p>{wa_btn()}<a class="btn alt" href="hire/">Hire Staff</a><a class="btn alt" href="apply/">Apply for a Job</a></div></div>
<section><div class="wrap"><h2>What Easy Hiring Pakistan does</h2><p>Easy Hiring Pakistan is a third party staff service in Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar. Employers do not get worker phone numbers from this website and workers do not get employer numbers here. Our office talks to both sides, checks documents and references, agrees the work and commission clearly, and then makes the introduction. This protects families, protects workers and keeps the process fair.</p><div class="urdu">ایزی ہائرنگ پاکستان گھروں کے لیے قابل اعتماد عملہ اور محنت کشوں کے لیے محفوظ روزگار کا ذریعہ ہے۔ دونوں فریق پہلے ہمارے دفتر سے رابطہ کرتے ہیں۔ شناخت، پولیس کردار سرٹیفکیٹ اور حوالہ جات کی جانچ کے بعد ملاقات کرائی جاتی ہے تاکہ دونوں طرف حفاظت رہے۔</div></div></section>
<section><div class="wrap"><h2>Our services</h2><div class="grid">{cat_cards}</div></div></section>
<section><div class="wrap"><h2>How it works</h2><div class="grid"><div class="card"><h3>Step one</h3><p>Message our office on WhatsApp or send the hire form with your city and the staff you need.</p></div><div class="card"><h3>Step two</h3><p>We check identity documents, police character certificate and references before any introduction.</p></div><div class="card"><h3>Step three</h3><p>We agree duties, timings, salary and commission clearly with both sides, then we connect you.</p></div></div><a href="how-it-works/">Read the full process</a></div></section>
<section><div class="wrap"><h2>Cities we serve</h2><div class="grid">{city_cards}</div></div></section>
<section><div class="wrap"><h2>Why contact details stay protected</h2><p>Public phone numbers invite spam, fake profiles and unsafe direct deals. Protected profiles show only the details a family needs to decide, such as job type, city, age, qualifications and experience. The office stays in the middle until both sides agree, which keeps commission fair and gives both sides a place to call if a problem comes.</p>{wa_btn("Ask on WhatsApp")}</div></section>"""
urls.append(page("index.html","Easy Hiring Pakistan, Trusted Staff Hiring and Jobs Service","Hire checked nursing, patient attendant, elder care, maid, babysitter, cook, batman and driver staff in Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar through Easy Hiring Pakistan.",home))
simple={
"about/index.html":("About Easy Hiring Pakistan","Easy Hiring Pakistan is a third party staff hiring and jobs service that protects both employers and workers.","""<section><div class="wrap"><h1>About Easy Hiring Pakistan</h1><p>Easy Hiring Pakistan helps families and employers find checked staff and helps workers find safe and respectful jobs. Our office works as the trusted middle person. Both parties approach us, we check both sides, we agree the work clearly and we stay available after placement.</p><p>We serve Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar. Our services cover nursing, patient attendant, elder care, maid, babysitter, cook, batman and driver roles.</p><div class="urdu">ہمارا مقصد سادہ ہے۔ گھر والوں کو قابل اعتماد عملہ ملے اور محنت کش کو عزت اور حفاظت کے ساتھ کام ملے۔</div></div></section>"""),
"how-it-works/index.html":("How It Works, Easy Hiring Pakistan","How staff hiring works at Easy Hiring Pakistan, from WhatsApp enquiry to checked introduction.","""<section><div class="wrap"><h1>How it works</h1><h2>For employers</h2><p>Tell our office your city, the role you need, timings and duties. We shortlist checked staff, share protected profile details and arrange a meeting after both sides agree. Salary, duties and commission are agreed before work starts.</p><h2>For workers</h2><p>Send the application form or message our office. We check your identity, police character certificate and references in person through our office process. Your phone number is never shown on this website. When a suitable job comes, our office calls you first.</p><div class="urdu">طریقہ کار آسان ہے۔ پہلے دفتر سے رابطہ کریں، جانچ مکمل کریں، پھر دونوں فریقوں کی رضامندی سے ملاقات ہوتی ہے۔</div><p>"""+wa_btn()+"""</p></div></section>"""),
"safety-verification/index.html":("Safety and Verification, Easy Hiring Pakistan","How Easy Hiring Pakistan checks identity, police character certificate and references before placement.","""<section><div class="wrap"><h1>Safety and verification</h1><p>Before placement we check identity documents, police character certificate and references through our office. Private documents are never uploaded on this website and never shown publicly. Only basic profile details appear here, such as name, age, city, qualifications and job expertise.</p><p>Employers also share basic details with our office so workers know where they are going. If a problem comes after placement, both sides can call our office and we help resolve it fairly.</p><h2>Our safety promise</h2><p>No public phone numbers. No public home addresses. No private document uploads on the website. Clear duties and salary before work starts. Office support for both sides.</p></div></section>"""),
"for-job-seekers/index.html":("Jobs for Workers, Easy Hiring Pakistan","Apply for nursing, patient attendant, elder care, maid, babysitter, cook, batman and driver jobs through Easy Hiring Pakistan.","""<section><div class="wrap"><h1>For job seekers</h1><p>If you work in nursing, patient care, elder care, home help, childcare, cooking, batman duties or driving, our office can help you find respectful work in Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar.</p><p>Your contact details stay protected. Families see only basic profile details and our office calls you before any meeting. Keep your identity documents and police character certificate ready for office checking.</p><div class="urdu">اگر آپ کام کی تلاش میں ہیں تو درخواست فارم بھریں یا واٹس ایپ پر دفتر سے رابطہ کریں۔ آپ کا نمبر ویب سائٹ پر ظاہر نہیں ہوگا۔</div><p><a class="btn" href="../apply/">Apply as Worker</a>"""+wa_btn()+"""</p></div></section>"""),
"for-employers/index.html":("Hire Checked Staff, Easy Hiring Pakistan","Hire checked home and care staff through Easy Hiring Pakistan with protected contact details.","""<section><div class="wrap"><h1>For employers</h1><p>Tell us the role, city, timings and duties. We shortlist staff after identity, police character certificate and reference checks, then arrange the introduction with clear salary and commission agreed in advance.</p><p>You never need to share your home address or phone number publicly. Our office handles first contact and stays available after placement.</p><p><a class="btn" href="../hire/">Hire Staff</a>"""+wa_btn()+"""</p></div></section>"""),
"contact/index.html":("Contact Easy Hiring Pakistan","Contact Easy Hiring Pakistan on WhatsApp or email for staff hiring and job enquiries.","""<section><div class="wrap"><h1>Contact us</h1><p>The fastest way to reach our office is WhatsApp. Tell us your city and whether you want to hire staff or find a job.</p><p>"""+wa_btn("WhatsApp Our Office")+f"""</p><p>Email us at <a href="mailto:{EMAIL}">{EMAIL}</a> for written enquiries.</p><p>We serve Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar.</p></div></section>"""),
"privacy/index.html":("Privacy Policy, Easy Hiring Pakistan","How Easy Hiring Pakistan handles enquiry details and protects contact information.","""<section><div class="wrap"><h1>Privacy policy</h1><p>We collect only the details needed to respond to a hiring or job enquiry, such as name, city, role and contact number shared with our office. Contact details are not published on this website. Private identity documents are checked through our office process and are not uploaded or displayed here.</p><p>We share basic profile details with a possible employer or worker only to arrange an introduction and only through our office. We do not sell personal details. To ask about your details, contact our office on WhatsApp or email.</p></div></section>"""),
"terms/index.html":("Terms of Service, Easy Hiring Pakistan","Terms for using the Easy Hiring Pakistan staff hiring and jobs service.","""<section><div class="wrap"><h1>Terms of service</h1><p>Easy Hiring Pakistan works as a third party introduction service between employers and workers. Duties, timings, salary and commission must be agreed clearly before work starts. Both sides should confirm the agreement with our office.</p><p>Verification reduces risk but no service can guarantee human behaviour. Employers should supervise work in their home and workers should follow agreed duties and house rules. If a dispute comes, contact our office first so we can help both sides resolve it fairly.</p><p>Any initial fee or commission policy is confirmed by our office before placement. No payment is taken through this website.</p></div></section>""")}
for path,(t,d,b) in simple.items(): urls.append(page(path,t,d,b,crumb=t.split(",")[0]))
# profiles
sample="""<section><div class="wrap"><h1>Worker profiles</h1><p>Profiles here are protected. You will see job type, city, age, qualifications and experience, but never a phone number or home address. Message our office on WhatsApp and we will arrange the introduction after checking both sides.</p><p>Real checked profiles are being added by our office. The card below shows the exact layout each real profile will use.</p><div class="grid"><div class="card profile"><span class="badge">Sample layout</span><h3>Staff name shown here</h3><p>Job type shown here. City shown here. Age shown here.</p><p>Qualifications and job expertise shown here in plain words.</p><p>Identity, police character certificate and references checked by office before introduction.</p>"""+wa_btn("Ask About This Profile")+"""</div></div><h2>Browse by service</h2><div class="grid">"""+"".join(f'<div class="card"><h3>{n}</h3><p>{d}</p><a href="../categories/{s}/">See service</a></div>' for s,n,d in CATS)+"""</div></div></section>"""
urls.append(page("worker-profiles/index.html","Protected Worker Profiles, Easy Hiring Pakistan","Protected staff profiles at Easy Hiring Pakistan with no public phone numbers or home addresses.",sample,crumb="Worker Profiles"))
def form_page(path,title,desc,heading,intro,fields,subject):
    opts="".join(f"<option>{n}</option>" for s,n,d in CATS)
    cities="".join(f"<option>{c}</option>" for c in CITIES)
    body=f"""<section><div class="wrap"><h1>{heading}</h1><p>{intro}</p>
<!-- Form endpoint placeholder. Replace the form action with the Formspree endpoint when the office account is ready. Until then the form opens an email to the office. -->
<form action="mailto:{EMAIL}" method="post" enctype="text/plain" data-formspree-endpoint="REPLACE_WITH_FORMSPREE_ENDPOINT">
{fields}
<label>Your city</label><select name="city">{cities}</select>
<label>Service or job type</label><select name="service">{opts}</select>
<label>Message</label><textarea name="message" rows="5" placeholder="Write your needs in simple words"></textarea>
<button type="submit">Send to Office</button>
</form>
<p>Prefer WhatsApp. Message our office directly and we will reply in working hours.</p><p>{wa_btn()}</p>
<p>Never send identity document photos through this website form. Our office will guide you on checking documents safely.</p>
</div></section>"""
    return page(path,title,desc,body,crumb=heading)
urls.append(form_page("apply/index.html","Apply as Worker, Easy Hiring Pakistan","Apply for staff jobs through Easy Hiring Pakistan. Your contact details stay protected.","Apply as worker","Tell our office about your work experience. Your phone number goes only to our office and is never shown on this website.",'<label>Your name</label><input name="name" required><label>Age</label><input name="age" type="number" min="18" max="70"><label>Mobile or WhatsApp number</label><input name="phone" required><label>Qualifications</label><input name="qualifications"><label>Job expertise and experience</label><textarea name="experience" rows="4"></textarea>',"Worker application"))
urls.append(form_page("hire/index.html","Hire Staff, Easy Hiring Pakistan","Hire checked staff through Easy Hiring Pakistan with protected contact details.","Hire staff","Tell our office what staff you need. We will shortlist checked staff and contact you before any introduction.",'<label>Your name</label><input name="name" required><label>Mobile or WhatsApp number</label><input name="phone" required><label>Timings needed</label><input name="timings" placeholder="For example day duty or night duty"><label>Duties</label><textarea name="duties" rows="4"></textarea>',"Hire staff enquiry"))
faqs=[("How do I hire staff through Easy Hiring Pakistan","Message our office on WhatsApp or send the hire form with your city, role and timings. We shortlist checked staff and arrange the introduction after duties, salary and commission are agreed."),
("Are worker phone numbers shown on the website","No. Profiles are protected and contact details stay with our office until both sides agree to an introduction."),
("What checks are done before placement","Our office checks identity documents, police character certificate and references before placement. Private documents are never shown on this website."),
("Which cities do you serve","We serve Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar."),
("Which staff roles are available","Nursing, patient attendant, elder care, maid, babysitter, cook, batman and driver roles are available through our office."),
("How do workers apply for a job","Workers send the application form or message our office on WhatsApp. The office checks documents and calls the worker when a suitable job comes."),
("Is there a fee","Any initial fee or commission policy is confirmed clearly by our office before placement. No payment is taken through this website.")]
faq_body="<section><div class='wrap'><h1>Frequently asked questions</h1>"+"".join(f"<h2>{q}</h2><p>{a}</p>" for q,a in faqs)+"<p>"+wa_btn("Ask on WhatsApp")+"</p></div></section>"
faq_schema={"@context":"https://schema.org","@type":"FAQPage","mainEntity":[{"@type":"Question","name":q,"acceptedAnswer":{"@type":"Answer","text":a}} for q,a in faqs]}
urls.append(page("faq/index.html","Frequently Asked Questions, Easy Hiring Pakistan","Answers about hiring checked staff, protected profiles, verification, cities and fees at Easy Hiring Pakistan.",faq_body,schema=faq_schema,crumb="FAQ"))
for s,n,d in CATS:
    city_links=" ".join(f'<a href="../../cities/{slug(c)}/">{n} in {c}</a>' for c in CITIES)
    body=f"""<section><div class="wrap"><h1>{n} service in Pakistan</h1><p>{d}</p><p>Easy Hiring Pakistan arranges {n.lower()} staff in Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar. Our office checks identity, police character certificate and references before introduction. Contact details stay protected until both sides agree.</p><h2>How to hire {n.lower()} staff</h2><p>Message our office on WhatsApp with your city, timings and duties, or send the hire form. We shortlist checked staff, agree salary and commission clearly, then arrange the meeting.</p><p>{wa_btn()}<a class="btn alt" href="../../hire/">Hire Staff</a><a class="btn alt" href="../../apply/">Apply for {n} Jobs</a></p><h2>{n} by city</h2><p>{city_links}</p></div></section>"""
    urls.append(page(f"categories/{s}/index.html",f"{n} Service, Easy Hiring Pakistan",f"Hire checked {n.lower()} staff in Islamabad, Rawalpindi, Jhelum, Lahore, Abbottabad and Peshawar through Easy Hiring Pakistan.",body,crumb=n))
for c in CITIES:
    cat_links="".join(f'<div class="card"><h3>{n} in {c}</h3><p>{d}</p><a href="../../categories/{s}/">See {n} service</a></div>' for s,n,d in CATS)
    body=f"""<section><div class="wrap"><h1>Staff hiring and jobs in {c}</h1><p>Easy Hiring Pakistan helps families and employers in {c} hire checked staff and helps workers in {c} find safe jobs. Our office checks identity, police character certificate and references, keeps contact details protected and stays available after placement.</p><div class="grid">{cat_links}</div><p>{wa_btn()}<a class="btn alt" href="../../hire/">Hire Staff in {c}</a><a class="btn alt" href="../../apply/">Apply for Jobs in {c}</a></p></div></section>"""
    urls.append(page(f"cities/{slug(c)}/index.html",f"Staff Hiring and Jobs in {c}, Easy Hiring Pakistan",f"Hire checked nursing, patient attendant, elder care, maid, babysitter, cook, batman and driver staff in {c} through Easy Hiring Pakistan.",body,crumb=c))
open(os.path.join(ROOT,"styles.css"),"w").write(CSS)
sitemap='<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+"".join(f"<url><loc>{u}</loc></url>\n" for u in urls)+"</urlset>\n"
open(os.path.join(ROOT,"sitemap.xml"),"w").write(sitemap)
open(os.path.join(ROOT,"robots.txt"),"w").write(f"User-agent: *\nAllow: /\nSitemap: {BASE}/sitemap.xml\n")
print(len(urls),"pages")
for u in urls: print(u)
