import {
  Activity,
  ArrowDown,
  ArrowRight,
  BarChart3,
  Check,
  Compass,
  Database,
  Map,
  MapPinned,
  Sparkles,
} from "lucide-react";
import { Link } from "react-router-dom";
import { DashboardShell } from "../../layout/DashboardShell";
import "./LandingPage.css";

const sections = [
  {
    id: "overview",
    number: "01",
    title: "Pakistan’s climate at a glance.",
    label: "Climate overview",
    description:
      "See temperature and rainfall across Pakistan, Analyze provinces or districts.",
    points: ["View the summary of an area", "Compare provinces and districts"],
    action: "Climate overview",
    to: "/overview",
    icon: Compass,
    visual: "overview",
  },
  {
    id: "spatial",
    number: "02",
    title: "Find & explore your area on map.",
    label: "Climate map",
    description:
      "Choose a place and a topic—such as heat, rainfall or vegetation—to see how conditions vary on the map.",
    points: ["Choose a area", "Choose the data to view"],
    action: "Explore the climate map",
    to: "/spatial",
    icon: Map,
    visual: "spatial",
  },
  {
    id: "monitoring",
    number: "03",
    title: "Check conditions in your District.",
    label: "Monitoring",
    description:
      "Review district-level signals for heat, dry conditions, vegetation stress and cold, then open a district to learn more.",
    points: ["Spot unusual conditions", "Explore the signal behind an alert"],
    action: "View District Conditions",
    to: "/monitoring",
    icon: Activity,
    visual: "monitoring",
  },
  {
    id: "analytics",
    number: "04",
    title: "See how conditions change over time",
    label: "Charts & comparisons",
    description:
      "Use straightforward charts to compare places and follow climate measures through time. No data expertise is needed to get started.",
    points: ["Compare places and measures", "Follow changes over time"],
    action: "Explore the charts",
    to: "/analytics",
    icon: BarChart3,
    visual: "analytics",
  },
  {
    id: "data",
    number: "05",
    title: "Learn what the numbers mean",
    label: "Data & explanations",
    description:
      "Find plain-language explanations of each measure, where the data comes from, and how to download or use it.",
    points: ["Understand the measures and sources", "Find data downloads and API guidance"],
    action: "Browse the data guide",
    to: "/data",
    icon: Database,
    visual: "data",
  },
];

const FeaturePreview = ({ visual }: { visual: string }) => {
  if (visual === "monitoring") {
    return (
      <div className="home-preview home-preview--monitoring" aria-hidden="true">
        <div className="home-preview__topline">
          <span>Monitoring overview</span>
          <span className="home-preview__status"><span className="home-preview__status-dot" /> Ready to explore</span>
        </div>
        <video
          className="home-preview__monitoring-video"
          autoPlay
          loop
          muted
          playsInline
          preload="metadata"
          aria-hidden="true"
        >
          <source src="/videos/Monitoring_Page_web.mp4" type="video/mp4" />
        </video>
        <p className="home-preview__caption">District-level climate signals across Pakistan</p>
      </div>
    );
  }

  if (visual === "data") {
    return (
      <div className="home-preview home-preview--data" aria-hidden="true">
        <div className="home-preview__topline">
          <span>Climate data library</span>
          <span className="home-preview__status"><Check size={13} /> Explore</span>
        </div>
        {["Temperature", "Rainfall", "Vegetation", "Drought indicators"].map((item, index) => (
          <div className="home-preview__dataset" key={item}>
            <span className={`home-preview__dataset-icon home-preview__dataset-icon--${index}`}>
              {index === 0 ? "°" : index === 1 ? "≈" : index === 2 ? "↗" : "◎"}
            </span>
            <span>{item}</span>
            <ArrowRight size={15} />
          </div>
        ))}
        <p className="home-preview__caption">Sources, coverage and access in one place</p>
      </div>
    );
  }

  if (visual === "analytics") {
    return (
      <div className="home-preview home-preview--analytics" aria-hidden="true">
        <div className="home-preview__topline">
          <span>Climate signals</span>
          <span className="home-preview__tag">Analyze</span>
        </div>
        <div className="home-preview__chart">
          <div className="home-preview__chart-labels"><span>Compare</span><span>Observe</span></div>
          <video
            className="home-preview__chart-video"
            autoPlay
            loop
            muted
            playsInline
            preload="metadata"
            aria-hidden="true"
          >
            <source src="/videos/Analytics_Page_web.mp4" type="video/mp4" />
          </video>
        </div>
        <p className="home-preview__caption">A clearer view of change over time</p>
      </div>
    );
  }

  if (visual === "spatial") {
    return (
      <div className="home-preview home-preview--map">
        <div className="home-preview__topline">
          <span>Explore by location</span>
          <span className="home-preview__tag"><MapPinned size={13} /> Map view</span>
        </div>
        <div className="home-preview__map">
          <video
            className="home-preview__map-video"
            autoPlay
            loop
            muted
            controls
            playsInline
            preload="metadata"
            aria-label="Play the rainfall, flood, and temperature map preview"
          >
            <source src="/videos/Pakistan_Climate_Maps_web.mp4" type="video/mp4" />
          </video>
        </div>
        <p className="home-preview__caption">Play to explore rainfall, flood, and temperature maps</p>
      </div>
    );
  }

  return (
    <div className="home-preview home-preview--overview" aria-hidden="true">
      <div className="home-preview__topline">
        <span>Pakistan climate overview</span>
        <span className="home-preview__tag"><Sparkles size={13} /> Get oriented</span>
      </div>
      <div className="home-preview__overview-layout">
        <div className="home-preview__overview-map">
          <video
            className="home-preview__map-video"
            autoPlay
            loop
            muted
            playsInline
            preload="metadata"
            aria-hidden="true"
          >
            <source src="/videos/Overview_Page_web.mp4" type="video/mp4" />
          </video>
          <span className="home-preview__map-label">National view</span>
        </div>
        <div className="home-preview__overview-notes">
          <span className="home-preview__note"><i /> Temperature</span>
          <span className="home-preview__note"><i /> Rainfall</span>
          <span className="home-preview__note"><i /> Trends</span>
          <span className="home-preview__note"><i /> By district</span>
        </div>
      </div>
      <p className="home-preview__caption">A starting point for exploring climate conditions</p>
    </div>
  );
};

const ClimateMotionCard = () => (
  <section className="portal-home__video-card" aria-label="Pakistan climate portal preview">
    <div className="portal-home__video-card-header">
      <span className="portal-home__video-card-kicker"><span /> CLIMATE IN MOTION</span>
      <span className="portal-home__video-card-label"> preview</span>
    </div>
    <div className="portal-home__video-scene">
      <img
        className="portal-home__video-image"
        src="/videos/Pakistan_Climate_Portal_Promo_1280_HD.gif"
        alt="Animated promotional preview for the Pakistan Climate Portal"
      />
    </div>
    <div className="portal-home__video-card-footer">
      <div>
        <strong>Explore climate patterns across Pakistan</strong>
        <span>Maps, monitoring and trends at a glance</span>
      </div>
    </div>
  </section>
);

export const LandingPage = () => (
  <DashboardShell pageTitle="Home">
    <div className="portal-home">
      <section className="portal-home__hero" aria-labelledby="home-title">
        <div className="portal-home__hero-copy">
          <p className="portal-home__eyebrow"><span /> Pakistan Climate Watch</p>
          <h1 id="home-title">Explore Pakistan's climate.</h1>
          <p className="portal-home__intro">
            Explore temperature, rainfall, drought and vegetation. Compare areas, analyze
            changes over time, and find details for each measure.
          </p>
          <div className="portal-home__topics" aria-label="Climate topics">
            <span>Temperature</span>
            <span>Rainfall</span>
            <span>Drought</span>
            <span>Vegetation</span>
          </div>
          <div className="portal-home__hero-actions">
            <Link to="/overview" className="portal-home__button portal-home__button--primary">
              Overview <ArrowRight size={17} />
            </Link>
            <Link to="/spatial" className="portal-home__button portal-home__button--secondary">
              Open the map <ArrowRight size={17} />
            </Link>
          </div>
          <div className="portal-home__hero-footnote">
            <span className="portal-home__footnote-mark"><Check size={15} /></span>
              This portal shows climate data over time. It does not provide daily weather forecasts.          </div>
        </div>
        <div className="portal-home__hero-art"><ClimateMotionCard /></div>
        <a className="portal-home__scroll-cue" href="#overview">
          Scroll to explore <ArrowDown size={15} />
        </a>
      </section>

      {sections.map(({ id, number, title, label, description, points, action, to, icon: Icon, visual }, index) => (
        <section
          className={`page-globe-card portal-home__section${index % 2 ? " portal-home__section--reverse" : ""}`}
          id={id}
          key={id}
          aria-labelledby={`home-${id}-title`}
        >
          <div className="portal-home__section-copy">
            <p className="portal-home__eyebrow portal-home__eyebrow--muted">
              <span>{number}</span> {label}
            </p>
            <h2 id={`home-${id}-title`}>{title}</h2>
            <p className="portal-home__section-description">{description}</p>
            <ul className="portal-home__points">
              {points.map((point) => (
                <li key={point}><Check size={16} /> {point}</li>
              ))}
            </ul>
            <Link to={to} className="portal-home__section-link">
              {action} <ArrowRight size={17} />
            </Link>
          </div>
          <div className={`portal-home__visual portal-home__visual--${visual}`}>
            <div className="portal-home__visual-halo" />
            <FeaturePreview visual={visual} />
            <span className="portal-home__visual-icon"><Icon size={20} /></span>
          </div>
        </section>
      ))}

      <footer className="portal-home__footer">
        <Link to="/" className="portal-home__footer-brand">Pakistan Climate Watch</Link>
        <span>Understand local conditions and how they change over time.</span>
        <Link to="/data" className="portal-home__footer-link">Data & documentation <ArrowRight size={15} /></Link>
      </footer>
    </div>
  </DashboardShell>
);
