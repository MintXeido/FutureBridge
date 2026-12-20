FROM php:8.3-apache

RUN a2enmod rewrite headers

COPY <<'EOF' /usr/local/etc/php/conf.d/futurebridge-security.ini
expose_php = Off
display_errors = Off
log_errors = On
session.use_strict_mode = 1
session.use_only_cookies = 1
session.cookie_httponly = 1
session.cookie_samesite = Lax
EOF

COPY <<'EOF' /etc/apache2/conf-available/futurebridge-allow.conf
<Directory /var/www/html>
    AllowOverride All
    Options -Indexes
    Require all granted
</Directory>
ServerTokens Prod
ServerSignature Off
EOF

RUN a2enconf futurebridge-allow

COPY public/ /var/www/html/
RUN chown -R www-data:www-data /var/www/html

EXPOSE 80
