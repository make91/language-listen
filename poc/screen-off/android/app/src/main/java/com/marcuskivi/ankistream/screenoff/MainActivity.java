package com.marcuskivi.ankistream.screenoff;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // App-local plugins must be registered before the bridge is created in super.onCreate.
        registerPlugin(ScreenOffPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
