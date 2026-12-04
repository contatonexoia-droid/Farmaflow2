interface CourierCapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  server: {
    url: string;
    cleartext: boolean;
    allowNavigation: string[];
  };
  android: {
    allowMixedContent: boolean;
    backgroundColor?: string;
  };
}

const config: CourierCapacitorConfig = {
  appId: "online.farmaflow.motoboy",
  appName: "FarmaFlow Entregas",
  webDir: "www",
  server: {
    url: "https://farmaflow.online/admin?app=motoboy",
    cleartext: false,
    allowNavigation: ["farmaflow.online", "*.farmaflow.online"],
  },
  android: {
    allowMixedContent: false,
    backgroundColor: "#064e3b",
  },
};

export default config;
