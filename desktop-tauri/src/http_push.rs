use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct LoopbackEndpoint {
    pub host: String,
    pub port: u16,
    pub addr: SocketAddr,
}

impl LoopbackEndpoint {
    /// Strict loopback-only parser (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim().trim_end_matches('/');
        let rest = trimmed
            .strip_prefix("http://")
            .ok_or_else(|| "endpoint must start with http://".to_string())?;
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        if authority.contains('@') {
            return Err("userinfo is not allowed in endpoint".to_string());
        }
        let (host_raw, port_str) = authority
            .rsplit_once(':')
            .ok_or_else(|| "endpoint missing port".to_string())?;
        let host = host_raw.to_ascii_lowercase();
        let ip = match host.as_str() {
            "127.0.0.1" | "localhost" => std::net::Ipv4Addr::LOCALHOST,
            _ => return Err("only loopback endpoints (127.0.0.1/localhost) are allowed".to_string()),
        };
        let port: u16 = port_str.parse().map_err(|_| "invalid port".to_string())?;
        if port == 0 {
            return Err("port must be non-zero".to_string());
        }
        Ok(Self {
            host,
            port,
            addr: SocketAddr::from((ip, port)),
        })
    }

    pub fn base_url(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }

    pub fn post_json(&self, path: &str, token: &str, json_body: &str) -> Result<u16, String> {
        if !path.starts_with('/') || path.contains('\r') || path.contains('\n') {
            return Err("invalid path".to_string());
        }
        if token.contains('\r') || token.contains('\n') {
            return Err("invalid token".to_string());
        }
        let mut stream = TcpStream::connect_timeout(&self.addr, Duration::from_millis(600))
            .map_err(|e| format!("connect failed: {e}"))?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(600)));

        let req = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json_body}",
            self.port,
            json_body.len()
        );
        stream
            .write_all(req.as_bytes())
            .map_err(|e| format!("write failed: {e}"))?;

        let mut buf = [0u8; 128];
        let n = stream.read(&mut buf).map_err(|e| format!("read failed: {e}"))?;
        let head = std::str::from_utf8(&buf[..n]).unwrap_or("");
        let status = head
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        Ok(status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_loopback_and_malformed_endpoints() {
        assert!(LoopbackEndpoint::parse("http://127.0.0.1:4321").is_ok());
        assert!(LoopbackEndpoint::parse("http://localhost:4321/").is_ok());
        assert!(LoopbackEndpoint::parse("http://127.0.0.1:4321?x=1").is_ok());
        assert!(LoopbackEndpoint::parse("http://example.com:80").is_err());
        assert!(LoopbackEndpoint::parse("https://127.0.0.1:4321").is_err());
        assert!(LoopbackEndpoint::parse("http://127.0.0.1:0").is_err());
        assert!(LoopbackEndpoint::parse("http://user@127.0.0.1:4321").is_err());
        assert!(LoopbackEndpoint::parse("http://127.0.0.1:4321@evil.com:80").is_err());
    }

    #[test]
    fn rejects_crlf_in_path_or_token() {
        let ep = LoopbackEndpoint::parse("http://127.0.0.1:4321").unwrap();
        assert!(ep.post_json("no-slash", "tok", "{}").is_err());
        assert!(ep.post_json("/ok\r\nX-Bad: 1", "tok", "{}").is_err());
        assert!(ep.post_json("/ok", "tok\r\nX-Bad: 1", "{}").is_err());
    }
}
