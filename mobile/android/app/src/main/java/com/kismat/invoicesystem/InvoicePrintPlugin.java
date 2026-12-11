package com.kismat.invoicesystem;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintJob;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Prints an invoice through the Android print service (Wi-Fi / Bluetooth printers that have a
 * print service installed, or "Save as PDF"). The web layer sends self-contained HTML
 * (CSS inlined, images as data: URLs); it is laid out in an off-screen WebView and printed.
 */
@CapacitorPlugin(name = "InvoicePrint")
public class InvoicePrintPlugin extends Plugin {

    // Keep a reference until the print system has taken the document, or it may be collected.
    private WebView printView;

    @PluginMethod
    public void print(PluginCall call) {
        final String html = call.getString("html");
        final String jobName = call.getString("jobName", "Invoice");
        final boolean thermal = Boolean.TRUE.equals(call.getBoolean("thermal", false));
        if (html == null || html.isEmpty()) {
            call.reject("Nothing to print.");
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                WebView view = new WebView(getActivity());
                view.getSettings().setJavaScriptEnabled(false);
                view.getSettings().setAllowFileAccess(false);
                view.setWebViewClient(new WebViewClient() {
                    private boolean started = false;

                    @Override
                    public void onPageFinished(WebView v, String url) {
                        if (started) return;
                        started = true;
                        try {
                            PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                            PrintDocumentAdapter adapter = v.createPrintDocumentAdapter(jobName);
                            PrintAttributes.Builder attrs = new PrintAttributes.Builder()
                                .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                            if (thermal) {
                                // 80 mm roll (3.15 in), long page; thermal printer services adjust it.
                                attrs.setMediaSize(new PrintAttributes.MediaSize("thermal_80mm", "80 mm roll", 3150, 11690));
                            } else {
                                attrs.setMediaSize(PrintAttributes.MediaSize.ISO_A4);
                            }
                            PrintJob job = pm.print(jobName, adapter, attrs.build());
                            call.resolve();
                        } catch (Exception e) {
                            call.reject("Could not open the print screen: " + e.getMessage());
                        }
                    }
                });
                printView = view;
                view.loadDataWithBaseURL("https://localhost/", html, "text/html", "UTF-8", null);
            } catch (Exception e) {
                call.reject("Could not prepare the invoice for printing: " + e.getMessage());
            }
        });
    }
}
