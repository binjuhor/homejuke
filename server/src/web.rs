//! Requests to other servers, encrypted or not.

use axum::body::Body;
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::{
    client::legacy::{self, connect::HttpConnector},
    rt::TokioExecutor,
};

pub type Client = legacy::Client<HttpsConnector<HttpConnector>, Body>;

pub fn client() -> Client {
    // Newer methods against quantum computers are slow to build, and nothing secret is sent from here.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let https = HttpsConnectorBuilder::new()
        .with_provider_and_webpki_roots(provider)
        .expect("the encryption settings should work")
        .https_or_http()
        .enable_http1()
        .build();
    // Others close connections without warning, which would lose the next request on them.
    legacy::Client::builder(TokioExecutor::new())
        .pool_max_idle_per_host(0)
        .build(https)
}
