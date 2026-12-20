# Headless operator client only — no GTK3/pygobject, which needs native
# libraries this image doesn't install. Used as the "operator" role in
# ../mitm/docker-compose.yml, whose build context is scenarios/plant (one
# level up from here), hence the client/ prefix on the COPY sources below.

FROM python:3.12-slim
WORKDIR /client
RUN pip install --no-cache-dir "pymodbus<3.9"
COPY client/common.py client/operator_cli.py ./
ENTRYPOINT ["python3"]
CMD ["operator_cli.py"]
